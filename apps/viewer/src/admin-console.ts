import {
  listDevices,
  listPasswordResetRequests,
  listUsers,
  openAdminWindow,
} from './api';
import { renderAccountsTab } from './admin/accounts-tab';
import { renderAuditLogsTab } from './admin/audit-logs-tab';
import {
  TAB_HEADINGS,
  element,
  errorMessage,
  type AdminTab,
  type AdminTabContext,
  type ToolAdminTab,
} from './admin/context';
import { DevicesTab } from './admin/devices-tab';
import { renderGrantsTab } from './admin/grants-tab';
import { renderOverviewTab } from './admin/overview-tab';
import { renderPasswordResetsTab } from './admin/password-resets-tab';
import { RetrievalTab } from './admin/retrieval-tab';
import { RoutesTab } from './admin/routes-tab';
import { renderServiceAccountsTab } from './admin/service-accounts-tab';
import { renderSettingsTab } from './admin/settings-tab';
import { renderSourcesTab } from './admin/sources-tab';
import { renderReportTemplatesTab } from './admin/templates-tab';
import { renderWorkloadTab } from './admin/workload-tab';
import { LifecyclePanel } from './lifecycle-panel';
import { RouterPanel } from './router-panel';
import { TransformTasksPanel } from './transform-tasks-panel';
import type { AdminUser, DicomDevice, PasswordResetRequest } from './types';

function resolveInitialTab(): { tab: AdminTab; subTab: string | null } {
  const requested = localStorage.getItem('admin-console.initial-tab');
  if (requested) localStorage.removeItem('admin-console.initial-tab');
  if (requested === 'peers') return { tab: 'devices', subTab: 'peers' };
  if (requested === 'router-monitor') return { tab: 'routes', subTab: 'topology' };
  if (requested && requested in TAB_HEADINGS) {
    return { tab: requested as AdminTab, subTab: null };
  }
  return { tab: 'overview', subTab: null };
}

function isToolTab(tab: AdminTab): tab is ToolAdminTab {
  return tab === 'transform-tasks' || tab === 'lifecycle';
}

export class AdminConsole {
  private readonly dialog = element<HTMLDialogElement>('admin-console-dialog');
  private readonly error = element<HTMLElement>('admin-console-error');
  private readonly notice = document.getElementById('admin-console-notice');
  private readonly body = element<HTMLElement>('admin-console-body');
  private readonly transformTasksPanel: TransformTasksPanel;
  private readonly routerPanel: RouterPanel;
  private readonly lifecyclePanel: LifecyclePanel;

  private readonly devicesTab = new DevicesTab();
  private readonly retrievalTab = new RetrievalTab();
  private readonly routesTab: RoutesTab;

  private tab: AdminTab;
  private pendingSubTab: string | null = null;
  private devices: DicomDevice[] = [];
  private devicesLoaded = false;
  private users: AdminUser[] = [];
  private usersLoaded = false;
  private passwordResetRequests: PasswordResetRequest[] = [];
  private resetsLoaded = false;
  private dirty = false;
  private noticeTimer: number | null = null;
  private refreshGeneration = 0;
  private renderGeneration = 0;

  constructor(private readonly reportError: (message: string) => void) {
    const initial = resolveInitialTab();
    this.tab = initial.tab;
    this.pendingSubTab = initial.subTab;

    this.transformTasksPanel = new TransformTasksPanel(reportError);
    this.routerPanel = new RouterPanel(reportError);
    this.lifecyclePanel = new LifecyclePanel(reportError);
    this.routesTab = new RoutesTab(this.routerPanel);

    element<HTMLButtonElement>('admin-console-btn').addEventListener('click', () => {
      void this.openWorkspace();
    });
    this.dialog.addEventListener('close', () => this.deactivateToolPanels());
    element<HTMLButtonElement>('admin-console-refresh').addEventListener('click', () => {
      this.invalidateTabCaches(this.tab);
      void this.refresh();
    });
    document.getElementById('admin-console-close')?.addEventListener('click', () => {
      this.close();
    });

    for (const button of document.querySelectorAll<HTMLButtonElement>('[data-admin-tab]')) {
      button.addEventListener('click', () => {
        const nextTab = button.dataset.adminTab as AdminTab | undefined;
        if (nextTab) this.selectTab(nextTab);
      });
    }
  }

  async open(tab: AdminTab = this.tab): Promise<void> {
    if (!this.dialog.open) this.dialog.showModal();
    this.tab = tab;
    this.dirty = false;
    this.syncTabChrome();
    await this.refresh();
  }

  async openWorkspace(tab: AdminTab = 'overview'): Promise<void> {
    try {
      localStorage.setItem('admin-console.initial-tab', tab);
      await openAdminWindow();
    } catch {
      await this.open(tab);
    }
  }

  close(): void {
    if (this.dirty && !window.confirm('当前页面有未保存的修改，确认离开？')) {
      return;
    }
    this.dirty = false;
    this.deactivateToolPanels();
    if (this.dialog.open) this.dialog.close();
  }

  private invalidateTabCaches(tab: AdminTab): void {
    if (tab === 'overview' || tab === 'devices' || tab === 'grants' || tab === 'sources' || tab === 'retrieval' || tab === 'routes') {
      this.devicesLoaded = false;
    }
    if (tab === 'overview' || tab === 'accounts' || tab === 'grants') {
      this.usersLoaded = false;
    }
    if (tab === 'overview' || tab === 'password-resets') {
      this.resetsLoaded = false;
    }
  }

  private showError(message: string): void {
    this.error.textContent = message;
    this.error.classList.remove('dialog-success');
    this.error.hidden = false;
    this.reportError(message);
  }

  private showSuccess(message: string): void {
    if (this.noticeTimer !== null) {
      window.clearTimeout(this.noticeTimer);
      this.noticeTimer = null;
    }
    if (this.notice) {
      this.notice.textContent = message;
      this.notice.hidden = false;
      this.noticeTimer = window.setTimeout(() => {
        if (this.notice) this.notice.hidden = true;
      }, 4_000);
      return;
    }
    this.error.textContent = message;
    this.error.classList.add('dialog-success');
    this.error.hidden = false;
  }

  private clearError(): void {
    this.error.hidden = true;
  }

  private selectTab(tab: AdminTab, subTab?: string): void {
    if (tab !== this.tab && this.dirty && !window.confirm('当前页面有未保存的修改，确认离开？')) {
      return;
    }
    if (tab !== this.tab) this.dirty = false;
    if (this.tab === 'retrieval' && tab !== 'retrieval') this.retrievalTab.stopPolling();
    if (this.tab === 'routes' && tab !== 'routes') this.routesTab.deactivate();
    if (subTab) this.pendingSubTab = subTab;
    this.tab = tab;
    this.syncTabChrome();
    void this.refresh();
  }

  private syncTabChrome(): void {
    for (const button of document.querySelectorAll<HTMLButtonElement>('[data-admin-tab]')) {
      const isActive = button.dataset.adminTab === this.tab;
      button.classList.toggle('active', isActive);
      if (isActive) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    }
    const [title, subtitle] = TAB_HEADINGS[this.tab] ?? TAB_HEADINGS.overview;
    element('admin-console-title').textContent = title;
    element('admin-console-subtitle').textContent = subtitle;
  }

  private showCurrentSurface(): void {
    const tool = isToolTab(this.tab);
    this.body.hidden = tool;
    element('transform-tasks-panel').hidden = this.tab !== 'transform-tasks';
    element('lifecycle-panel').hidden = this.tab !== 'lifecycle';
    if (this.tab !== 'routes') {
      element('dicom-router-panel').hidden = true;
    }
    if (!tool) {
      this.transformTasksPanel.deactivate();
      this.lifecyclePanel.deactivate();
    }
  }

  private activateToolPanel(tab: ToolAdminTab): void {
    this.transformTasksPanel.deactivate();
    this.lifecyclePanel.deactivate();
    if (tab === 'transform-tasks') {
      void this.transformTasksPanel.activate().catch((err) => this.showError(errorMessage(err)));
    } else {
      void this.lifecyclePanel.activate().catch((err) => this.showError(errorMessage(err)));
    }
  }

  private deactivateToolPanels(): void {
    this.retrievalTab.stopPolling();
    this.routesTab.deactivate();
    this.transformTasksPanel.deactivate();
    this.lifecyclePanel.deactivate();
    if (this.noticeTimer !== null) {
      window.clearTimeout(this.noticeTimer);
      this.noticeTimer = null;
    }
  }

  private createTabContext(): AdminTabContext {
    return {
      body: this.body,
      showError: (message) => this.showError(message),
      showSuccess: (message) => this.showSuccess(message),
      clearError: () => this.clearError(),
      selectTab: (tab, subTab) => this.selectTab(tab, subTab),
      consumeSubTab: () => {
        const val = this.pendingSubTab;
        this.pendingSubTab = null;
        return val;
      },
      refresh: () => {
        this.invalidateTabCaches(this.tab);
        return this.refresh();
      },
      setDirty: (dirty) => {
        this.dirty = dirty;
      },
      isCurrent: (generation, tab) => generation === this.renderGeneration && tab === this.tab,
      nextRenderGeneration: () => ++this.renderGeneration,
      getDevices: async (force = false) => {
        if (!force && this.devicesLoaded) return this.devices;
        this.devices = await listDevices();
        this.devicesLoaded = true;
        return this.devices;
      },
      setDevices: (devices) => {
        this.devices = devices;
        this.devicesLoaded = true;
      },
      getUsers: async (force = false) => {
        if (!force && this.usersLoaded) return this.users;
        this.users = await listUsers();
        this.usersLoaded = true;
        return this.users;
      },
      setUsers: (users) => {
        this.users = users;
        this.usersLoaded = true;
      },
      getPasswordResetRequests: async (force = false) => {
        if (!force && this.resetsLoaded) return this.passwordResetRequests;
        this.passwordResetRequests = await listPasswordResetRequests();
        this.resetsLoaded = true;
        return this.passwordResetRequests;
      },
      setPasswordResetRequests: (requests) => {
        this.passwordResetRequests = requests;
        this.resetsLoaded = true;
      },
    };
  }

  async refresh(): Promise<void> {
    const generation = ++this.refreshGeneration;
    const requestedTab = this.tab;
    this.clearError();
    this.syncTabChrome();
    try {
      this.showCurrentSurface();
      if (isToolTab(requestedTab)) {
        this.activateToolPanel(requestedTab);
        return;
      }
      const ctx = this.createTabContext();
      if (requestedTab === 'overview') await renderOverviewTab(ctx);
      else if (requestedTab === 'devices') await this.devicesTab.render(ctx);
      else if (requestedTab === 'retrieval') await this.retrievalTab.render(ctx);
      else if (requestedTab === 'routes') await this.routesTab.render(ctx);
      else if (requestedTab === 'accounts') await renderAccountsTab(ctx);
      else if (requestedTab === 'grants') await renderGrantsTab(ctx);
      else if (requestedTab === 'password-resets') await renderPasswordResetsTab(ctx);
      else if (requestedTab === 'service-accounts') await renderServiceAccountsTab(ctx);
      else if (requestedTab === 'sources') await renderSourcesTab(ctx);
      else if (requestedTab === 'report-templates') await renderReportTemplatesTab(ctx);
      else if (requestedTab === 'workload') await renderWorkloadTab(ctx);
      else if (requestedTab === 'settings') await renderSettingsTab(ctx);
      else if (requestedTab === 'audit-logs') await renderAuditLogsTab(ctx);

      if (requestedTab !== this.tab || generation !== this.refreshGeneration) return;
    } catch (error) {
      if (requestedTab === this.tab && generation === this.refreshGeneration) {
        this.showError(errorMessage(error));
      }
    }
  }
}
