import {
  approveDevice,
  createUser,
  getInstitutionSettings,
  listDevices,
  listAdminReportTemplates,
  saveAdminReportTemplate,
  publishAdminReportTemplate,
  archiveAdminReportTemplate,
  listAdminReportTemplateVersions,
  listRetrievalSources,
  configureRetrievalSource,
  queryRetrievalSource,
  moveRetrievalStudy,
  listRetrievalJobs,
  cancelRetrievalJob,
  listPasswordResetRequests,
  listSeriesSources,
  listUserDeviceGrants,
  listUsers,
  listUserPermissions,
  registerDevice,
  replaceUserDeviceGrants,
  replaceUserPermissions,
  reviewPasswordResetRequest,
  resolveSeriesSource,
  setDeviceStatus,
  updateUser,
  updateInstitutionSettings,
  workloadReport,
  openAdminWindow,
  adoptObservedDicomPeer,
  approveRouteDestination,
  deleteRouteDestination,
  getLocalDicomNode,
  listObservedDicomPeers,
  listRouteDestinations,
  saveRouteDestination,
  testRouteDestination,
} from './api';
import type { AdminUser, DicomDevice, InstitutionLlmSettings, LocalDicomNode, ObservedDicomPeer, PasswordResetRequest, RemotePacsStudy, ReportTemplate, ReportTemplateVersion, RetrievalJob, RouteDestination, RouteDestinationInput, SeriesSourceEntry, WorkloadRow } from './types';
import { Save, createIcons } from 'lucide';
import { LifecyclePanel } from './lifecycle-panel';
import { RouterPanel } from './router-panel';
import { TransformTasksPanel } from './transform-tasks-panel';

function element<T extends HTMLElement = HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) throw new Error(`缺少元素 #${id}`);
  return found as T;
}

type ToolAdminTab = 'transform-tasks' | 'router-monitor' | 'lifecycle';
type AdminTab = 'overview' | 'accounts' | 'password-resets' | 'devices' | 'retrieval' | 'sources' | 'grants' | 'routes' | 'peers' | 'workload' | 'settings' | 'report-templates' | ToolAdminTab;

const TAB_HEADINGS: Record<AdminTab, [string, string]> = {
  overview: ['运行概览', '关键状态、待办事项与管理入口'],
  devices: ['设备管理', '入站身份、准入状态与检索源基础信息'],
  retrieval: ['外部 PACS', '查询、拉取与后台任务进度'],
  peers: ['观测对端', '从实际入站连接采纳设备身份'],
  routes: ['Router 目的地', '出站目标配置、设备关联与健康检查'],
  'transform-tasks': ['转换任务', 'DICOM 标签修订与版本回滚流水'],
  'router-monitor': ['Router 运行监控', '在线拓扑、节点健康与接入申请'],
  lifecycle: ['生命周期管理', '存储层级、自动策略与治理审计'],
  accounts: ['账号管理', '机构账号、角色与临床权限'],
  'password-resets': ['密码重置审核', '审核用户自助申请，不接触密码内容'],
  grants: ['用户授权', '按设备范围控制影像访问边界'],
  sources: ['来源异常复核', '处理历史未归属或来源冲突的序列'],
  workload: ['工作量', '按人员与日期汇总临床工作'],
  settings: ['机构设置', '管理机构级运行策略'],
  'report-templates': ['报告模板', '来源、版本与发布状态；发布前必须完成科室审核'],
};

const SOURCE_STATUS_LABELS: Record<string, string> = {
  legacy_unattributed: '历史未归属',
  needs_review: '待复核',
  trusted: '已归属',
};

/**
 * 管理员控制台：设备注册/批准、来源异常复核、用户设备授权。
 * 仅 admin 可见（入口按钮由 app.ts 按角色控制显隐）。
 */
export class AdminConsole {
  private readonly dialog = element<HTMLDialogElement>('admin-console-dialog');
  private readonly error = element<HTMLElement>('admin-console-error');
  private readonly body = element<HTMLElement>('admin-console-body');
  private readonly transformTasksPanel: TransformTasksPanel;
  private readonly routerPanel: RouterPanel;
  private readonly lifecyclePanel: LifecyclePanel;

  private tab: AdminTab = initialAdminTab();
  private devices: DicomDevice[] = [];
  private users: AdminUser[] = [];
  private passwordResetRequests: PasswordResetRequest[] = [];
  private retrievalSources: DicomDevice[] = [];
  private retrievalResults: RemotePacsStudy[] = [];
  private retrievalJobs: RetrievalJob[] = [];
  private observedPeers: ObservedDicomPeer[] = [];
  private routeDestinations: RouteDestination[] = [];
  private reportTemplates: ReportTemplate[] = [];
  private selectedReportTemplate: ReportTemplate | null = null;
  private reportTemplateVersions: ReportTemplateVersion[] = [];
  private localDicomNode: LocalDicomNode | null = null;
  private routeEditorId: string | null = null;
  private retrievalPollingTimer: number | null = null;
  /** 每次刷新/导航递增；旧请求完成后不得覆盖当前栏目。 */
  private refreshGeneration = 0;
  private sourcesOffset = 0;
  /** 渲染代际：每次渲染自增；过期渲染不得写 DOM（防快速点击时的交错渲染）。 */
  private renderGeneration = 0;

  constructor(private readonly reportError: (message: string) => void) {
    this.transformTasksPanel = new TransformTasksPanel(reportError);
    this.routerPanel = new RouterPanel(reportError);
    this.lifecyclePanel = new LifecyclePanel(reportError);
    element<HTMLButtonElement>('admin-console-btn').addEventListener('click', () => void this.openWorkspace());
    this.dialog.addEventListener('close', () => this.deactivateToolPanels());
    element<HTMLButtonElement>('admin-console-refresh').addEventListener('click', () => void this.refresh());
    for (const button of document.querySelectorAll<HTMLButtonElement>('[data-admin-tab]')) {
      button.addEventListener('click', () => {
        this.selectTab(button.dataset.adminTab as AdminTab);
      });
    }
  }

  async open(tab: AdminTab = this.tab): Promise<void> {
    if (!this.dialog.open) this.dialog.showModal();
    this.tab = tab;
    this.syncTabChrome();
    await this.refresh();
  }

  async openWorkspace(tab: AdminTab = 'overview'): Promise<void> {
    try {
      localStorage.setItem('admin-console.initial-tab', tab);
      await openAdminWindow();
    } catch {
      // Web/Playwright fallback: there is no Tauri window host, so keep the
      // existing dialog usable for browser-based acceptance tests.
      await this.open(tab);
    }
  }

  close(): void {
    this.deactivateToolPanels();
    if (this.dialog.open) this.dialog.close();
  }

  private showError(message: string): void {
    this.error.textContent = message;
    this.error.classList.remove('dialog-success');
    this.error.hidden = false;
    this.reportError(message);
  }

  private showSuccess(message: string): void {
    this.error.textContent = message;
    this.error.classList.add('dialog-success');
    this.error.hidden = false;
  }

  private clearError(): void {
    this.error.hidden = true;
  }

  async refresh(): Promise<void> {
    const generation = ++this.refreshGeneration;
    const requestedTab = this.tab;
    this.clearError();
    try {
      this.showCurrentSurface();
      if (isToolTab(requestedTab)) {
        this.activateToolPanel(requestedTab);
        return;
      }
      const [devices, users, passwordResetRequests] = await Promise.all([
        listDevices(),
        listUsers(),
        listPasswordResetRequests(),
      ]);
      this.devices = devices;
      this.users = users;
      this.passwordResetRequests = passwordResetRequests;
      if (requestedTab !== this.tab || generation !== this.refreshGeneration) return;
      if (requestedTab === 'overview') this.renderOverview();
      else if (requestedTab === 'accounts') await this.renderAccounts();
      else if (requestedTab === 'password-resets') this.renderPasswordResetRequests();
      else if (requestedTab === 'devices') await this.renderDevices();
      else if (requestedTab === 'retrieval') await this.renderRetrieval();
      else if (requestedTab === 'sources') await this.renderSources();
      else if (requestedTab === 'grants') await this.renderGrants();
      else if (requestedTab === 'routes') await this.renderRoutes();
      else if (requestedTab === 'peers') await this.renderObservedPeers();
      else if (requestedTab === 'workload') await this.renderWorkload();
      else if (requestedTab === 'report-templates') await this.renderReportTemplates();
      else await this.renderSettings();
    } catch (error) {
      if (requestedTab === this.tab && generation === this.refreshGeneration) this.showError(errorMessage(error));
    }
  }

  private renderOverview(): void {
    const generation = ++this.renderGeneration;
    const fragment = document.createDocumentFragment();
    const active = this.activeDevices();
    const pending = this.devices.filter((device) => device.status === 'pending');
    const retrieval = this.devices.filter((device) => device.is_retrieval_source && device.status === 'active');
    const metrics = document.createElement('div');
    metrics.className = 'admin-overview-metrics';
    const metric = (label: string, value: string, tone: string, tab: AdminTab) => {
      const button = document.createElement('button');
      button.type = 'button'; button.className = `admin-metric admin-metric-${tone}`;
      button.innerHTML = `<span>${label}</span><strong>${value}</strong><small>查看详情 <span aria-hidden="true">→</span></small>`;
      button.addEventListener('click', () => this.selectTab(tab));
      metrics.append(button);
    };
    metric('待处理设备', String(pending.length), pending.length ? 'warning' : 'neutral', 'devices');
    metric('已启用设备', String(active.length), 'success', 'devices');
    metric('检索源', String(retrieval.length), 'info', 'retrieval');
    metric('待审密码申请', String(this.passwordResetRequests.length), this.passwordResetRequests.length ? 'warning' : 'neutral', 'password-resets');
    fragment.append(metrics);

    const grid = document.createElement('div'); grid.className = 'admin-overview-grid';
    const attention = document.createElement('section'); attention.className = 'admin-overview-panel';
    attention.innerHTML = '<div class="admin-panel-heading"><div><span class="admin-eyebrow">需要关注</span><h3>待办事项</h3></div></div>';
    const list = document.createElement('div'); list.className = 'admin-overview-list';
    const todo = [
      pending.length ? [`${pending.length} 台设备等待批准`, '确认来源身份后才能进入影像流程', 'devices'] : null,
      this.passwordResetRequests.length ? [`${this.passwordResetRequests.length} 个密码重置申请`, '管理员批准后新密码才会生效', 'password-resets'] : null,
    ].filter((item): item is [string, string, AdminTab] => item !== null);
    const empty = document.createElement('p');
    empty.className = 'admin-empty';
    empty.textContent = '当前没有待处理事项。';
    if (!todo.length) list.append(empty);
    for (const [title, detail, tab] of todo) {
      const item = document.createElement('button'); item.type = 'button'; item.className = 'admin-overview-item';
      item.innerHTML = `<span class="admin-overview-dot"></span><span><strong>${title}</strong><small>${detail}</small></span><span aria-hidden="true">→</span>`;
      item.addEventListener('click', () => this.selectTab(tab)); list.append(item);
    }
    attention.append(list);
    const map = document.createElement('section'); map.className = 'admin-overview-panel';
    map.innerHTML = '<div class="admin-panel-heading"><div><span class="admin-eyebrow">运行结构</span><h3>对端与数据边界</h3></div></div><p class="admin-overview-copy">设备是入站身份与授权主体；检索源复用设备身份。路由目的地是出站发送配置，保留独立协议与健康状态，后续可从已批准设备关联，避免重复录入。</p>';
    const links = document.createElement('div'); links.className = 'admin-overview-links';
    for (const [label, tab] of [['设备身份', 'devices'], ['观测对端', 'peers'], ['Router 目的地', 'routes'], ['外部检索', 'retrieval'], ['用户授权', 'grants']] as [string, AdminTab][]) {
      const link = document.createElement('button'); link.type = 'button'; link.className = 'admin-overview-link'; link.textContent = label; link.addEventListener('click', () => this.selectTab(tab)); links.append(link);
    }
    map.append(links); grid.append(attention, map); fragment.append(grid);
    const footer = document.createElement('div'); footer.className = 'admin-overview-footer'; footer.innerHTML = `<span>账号总数 <strong>${this.users.length}</strong></span><span>已启用账号 <strong>${this.users.filter((user) => user.is_active).length}</strong></span>`; fragment.append(footer);
    this.body.replaceChildren(fragment);
    void this.appendSourceIssueTodo(list, empty, generation);
  }

  private async appendSourceIssueTodo(list: HTMLElement, empty: HTMLElement, generation: number): Promise<void> {
    try {
      const hasSourceIssues = (await listSeriesSources(true, 1, 0)).length > 0;
      if (!hasSourceIssues || generation !== this.renderGeneration || this.tab !== 'overview') return;
      empty.remove();
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'admin-overview-item';
      item.innerHTML = '<span class="admin-overview-dot"></span><span><strong>检测到来源异常</strong><small>复核历史未归属或来源冲突的序列</small></span><span aria-hidden="true">→</span>';
      item.addEventListener('click', () => this.selectTab('sources'));
      list.append(item);
    } catch (error) {
      // 来源异常是补充状态，探测失败不能阻断管理员工作台首屏。
      console.warn('来源异常检查失败', error);
    }
  }

  private selectTab(tab: AdminTab): void {
    if (this.tab === tab) return;
    this.deactivateToolPanels();
    // Invalidate every in-flight renderer before exposing the new surface.
    this.renderGeneration += 1;
    this.tab = tab;
    this.syncTabChrome();
    this.showCurrentSurface();
    void this.refresh();
  }

  private syncTabChrome(): void {
    const [title, subtitle] = TAB_HEADINGS[this.tab];
    element<HTMLElement>('admin-console-title').textContent = title;
    element<HTMLElement>('admin-console-subtitle').textContent = subtitle;
    for (const candidate of document.querySelectorAll<HTMLButtonElement>('[data-admin-tab]')) {
      const active = candidate.dataset.adminTab === this.tab;
      candidate.classList.toggle('active', active);
      candidate.setAttribute('aria-current', active ? 'page' : 'false');
    }
  }

  private showCurrentSurface(): void {
    const toolIds: Record<ToolAdminTab, string> = {
      'transform-tasks': 'transform-tasks-panel',
      'router-monitor': 'dicom-router-panel',
      lifecycle: 'lifecycle-panel',
    };
    const currentTab = this.tab;
    const toolTab = isToolTab(currentTab);
    this.body.hidden = toolTab;
    for (const id of Object.values(toolIds)) element<HTMLElement>(id).hidden = true;
    if (toolTab) element<HTMLElement>(toolIds[currentTab]).hidden = false;
  }

  private activateToolPanel(tab: ToolAdminTab): void {
    const activation = tab === 'transform-tasks'
      ? this.transformTasksPanel.activate()
      : tab === 'router-monitor'
        ? this.routerPanel.activate()
        : this.lifecyclePanel.activate();
    // 工具页可能包含长轮询或远端健康检查；不能占用管理员导航的全局 busy 锁。
    void activation.catch((error) => {
      if (this.tab === tab) this.showError(errorMessage(error));
    });
  }

  private deactivateToolPanels(): void {
    this.stopRetrievalPolling();
    this.transformTasksPanel.deactivate();
    this.routerPanel.deactivate();
    this.lifecyclePanel.deactivate();
  }

  private async renderObservedPeers(): Promise<void> {
    const generation = ++this.renderGeneration;
    const fragment = document.createDocumentFragment();
    const note = document.createElement('p');
    note.className = 'admin-section-note';
    note.textContent = '观测对端来自入站 DIMSE 连接。采纳只会创建或匹配一个待批准设备，不会绕过设备审批，也不会自动获得出站发送权限。';
    fragment.append(note);
    try {
      this.observedPeers = await listObservedDicomPeers();
    } catch (error) {
      this.showError(errorMessage(error));
      return;
    }
    const list = document.createElement('div'); list.className = 'admin-list';
    if (!this.observedPeers.length) {
      const empty = document.createElement('p'); empty.className = 'admin-empty'; empty.textContent = '暂无观测到的 DICOM 对端。'; list.append(empty);
    }
    for (const peer of this.observedPeers) {
      const row = document.createElement('div'); row.className = 'admin-row';
      const info = document.createElement('div'); info.className = 'admin-row-info';
      const title = document.createElement('strong'); title.textContent = peer.calling_ae_title;
      const meta = document.createElement('span'); meta.textContent = `${peer.remote_host} · ${peer.status === 'connected' ? '连接中' : peer.status === 'recent' ? '最近活跃' : '离线'} · 连接 ${peer.association_count} 次`;
      info.append(title, meta);
      const existing = this.devices.find((device) => device.calling_ae_title === peer.calling_ae_title && device.source_ip === peer.remote_host);
      const actions = document.createElement('div'); actions.className = 'admin-row-actions';
      const action = document.createElement('button'); action.type = 'button'; action.className = 'command-button';
      action.textContent = existing ? `已采纳 · ${existing.status === 'pending' ? '待批准' : existing.status === 'active' ? '已启用' : '已禁用'}` : '采纳为设备';
      action.disabled = Boolean(existing);
      action.addEventListener('click', () => void this.adoptPeer(peer));
      actions.append(action); row.append(info, actions); list.append(row);
    }
    fragment.append(list);
    if (generation !== this.renderGeneration) return;
    this.body.replaceChildren(fragment);
  }

  private async adoptPeer(peer: ObservedDicomPeer): Promise<void> {
    try {
      const device = await adoptObservedDicomPeer(peer.id, { name: `设备 ${peer.calling_ae_title}` });
      this.showSuccess(`已采纳 ${peer.calling_ae_title}，设备进入“待批准”状态。`);
      this.devices = await listDevices();
      await this.renderObservedPeers();
      void device;
    } catch (error) { this.showError(errorMessage(error)); }
  }

  private async renderRoutes(): Promise<void> {
    const generation = ++this.renderGeneration;
    const fragment = document.createDocumentFragment();
    const note = document.createElement('p');
    note.className = 'admin-section-note';
    note.textContent = '目的地仍保留 DIMSE / STOW 的出站配置语义；关联设备只复用已批准的 AE/IP 身份，纯外部目标可以保持不关联。';
    fragment.append(note);
    try {
      const [destinationsResult, nodeResult] = await Promise.allSettled([
        listRouteDestinations(),
        getLocalDicomNode(),
      ]);
      if (destinationsResult.status === 'rejected') throw destinationsResult.reason;
      this.routeDestinations = destinationsResult.value;
      this.localDicomNode = nodeResult.status === 'fulfilled' ? nodeResult.value : null;
      if (nodeResult.status === 'rejected') {
        note.textContent += ' 当前未读取到本机 DIMSE 节点，Calling AE 需要手工填写。';
      }
    } catch (error) {
      this.showError(errorMessage(error));
      return;
    }
    fragment.append(this.routeDestinationEditor());
    const list = document.createElement('div'); list.className = 'admin-list';
    if (!this.routeDestinations.length) {
      const empty = document.createElement('p');
      empty.className = 'admin-empty';
      empty.textContent = '暂无 Router 目的地。可以从上方表单创建一个待批准目标。';
      list.append(empty);
    }
    for (const destination of this.routeDestinations) {
      const row = document.createElement('div'); row.className = 'admin-row admin-route-row';
      const info = document.createElement('div'); info.className = 'admin-row-info';
      const title = document.createElement('strong'); title.textContent = destination.name;
      const endpoint = destination.protocol === 'dimse' ? `${destination.host ?? '--'}:${destination.port ?? '--'}` : destination.stow_url ?? '--';
      const meta = document.createElement('span');
      meta.textContent = `${destination.protocol.toUpperCase()} · ${endpoint} · ${destination.device_name ? `关联设备：${destination.device_name}` : '未关联设备'} · ${destination.approval_status === 'approved' ? '已批准' : '待批准'} · ${destination.status === 'online' ? '在线' : destination.status === 'offline' ? '离线' : '未检测'}`;
      info.append(title, meta);
      const controls = document.createElement('div'); controls.className = 'admin-row-actions';
      const select = this.deviceOptions(destination.device_id, '不关联设备');
      const linkedInactive = destination.device_status && destination.device_status !== 'active';
      const status = document.createElement('span');
      status.className = 'admin-status';
      status.dataset.status = linkedInactive ? 'disabled' : destination.device_id ? 'active' : 'pending';
      status.textContent = linkedInactive ? `关联设备${destination.device_status === 'pending' ? '待批准' : '已禁用'}` : destination.device_id ? '已关联' : '未关联';
      const save = actionButton('保存关联', () => void this.saveRouteLink(destination, select.value || null));
      const edit = actionButton('编辑', () => {
        this.routeEditorId = destination.id;
        void this.renderRoutes();
      });
      const test = actionButton('检查', () => void this.testRoute(destination));
      test.disabled = destination.approval_status !== 'approved';
      controls.append(status, select, save, edit, test);
      if (destination.approval_status !== 'approved') {
        const approve = actionButton('批准', () => void this.approveRoute(destination));
        approve.classList.add('primary');
        controls.append(approve);
      }
      const remove = actionButton('删除', () => void this.removeRoute(destination));
      remove.classList.add('danger');
      controls.append(remove);
      row.append(info, controls); list.append(row);
    }
    fragment.append(list);
    if (generation !== this.renderGeneration) return;
    this.body.replaceChildren(fragment);
  }

  private routeDestinationEditor(): HTMLElement {
    const destination = this.routeDestinations.find((entry) => entry.id === this.routeEditorId);
    const section = document.createElement('section');
    section.className = 'admin-route-editor';
    const heading = document.createElement('div');
    heading.className = 'admin-panel-heading';
    const title = document.createElement('h3');
    title.textContent = destination ? `编辑目的地：${destination.name}` : '新建 Router 目的地';
    heading.append(title);
    const hint = document.createElement('span');
    hint.className = 'admin-editor-hint';
    hint.textContent = '选择已批准设备会自动带出远端 IP 和 Called AE；Calling AE 使用本机节点身份。';
    heading.append(hint);
    section.append(heading);

    const form = document.createElement('form');
    form.className = 'admin-route-form';
    const name = document.createElement('input');
    name.name = 'name'; name.required = true; name.maxLength = 100;
    name.placeholder = '例如：院内归档'; name.value = destination?.name ?? '';
    const protocol = document.createElement('select');
    protocol.name = 'protocol';
    for (const [value, label] of [['dimse', 'DIMSE'], ['stow', 'STOW-RS']] as const) {
      const option = document.createElement('option'); option.value = value; option.textContent = label; protocol.append(option);
    }
    protocol.value = destination?.protocol ?? 'dimse';
    const selectedDevice = destination?.device_id ? this.devices.find((entry) => entry.id === destination.device_id) : undefined;
    const device = this.deviceOptions(destination?.device_id ?? null, '不关联设备');
    device.setAttribute('name', 'device_id');
    const host = document.createElement('input');
    host.name = 'host'; host.placeholder = '例如：10.0.0.42'; host.value = destination?.host ?? selectedDevice?.source_ip ?? '';
    const port = document.createElement('input');
    port.name = 'port'; port.type = 'number'; port.min = '1'; port.max = '65535'; port.placeholder = '11112';
    port.value = destination?.port != null ? String(destination.port) : '11112';
    const called = document.createElement('input');
    called.name = 'called_ae_title'; called.maxLength = 16; called.placeholder = '远端 Called AE';
    called.value = destination?.called_ae_title ?? selectedDevice?.calling_ae_title ?? '';
    const calling = document.createElement('input');
    calling.name = 'calling_ae_title'; calling.maxLength = 16; calling.placeholder = '本机 Calling AE';
    calling.value = destination?.calling_ae_title ?? this.localDicomNode?.ae_title ?? 'REMOTE_PACS';
    const stowUrl = document.createElement('input');
    stowUrl.name = 'stow_url'; stowUrl.type = 'url'; stowUrl.placeholder = 'https://pacs.example/dicom-web/studies'; stowUrl.value = destination?.stow_url ?? '';
    const token = document.createElement('input');
    token.name = 'auth_token'; token.type = 'password'; token.placeholder = destination?.has_auth_token ? '已保存，留空保持不变' : 'Bearer Token（可选）';
    const caPem = document.createElement('textarea');
    caPem.name = 'ca_pem'; caPem.rows = 2; caPem.placeholder = destination?.has_ca_certificate ? '已保存，留空保持不变' : 'CA PEM（可选）';
    const enabled = document.createElement('input');
    enabled.name = 'enabled'; enabled.type = 'checkbox'; enabled.checked = destination?.enabled ?? true;
    const tls = document.createElement('input');
    tls.name = 'use_tls'; tls.type = 'checkbox'; tls.checked = destination?.use_tls ?? false;

    const dimseFields = document.createElement('div'); dimseFields.className = 'admin-route-dimse-fields';
    dimseFields.append(
      labelled('Host', host), labelled('端口', port), labelled('Called AE', called), labelled('Calling AE', calling),
      checkboxLabel('TLS', tls),
    );
    const stowFields = document.createElement('div'); stowFields.className = 'admin-route-stow-fields';
    stowFields.append(labelled('STOW URL', stowUrl), labelled('认证令牌', token), labelled('CA 证书', caPem));
    form.append(
      labelled('名称', name), labelled('协议', protocol), labelled('关联设备', device),
      dimseFields, stowFields, checkboxLabel('启用', enabled),
    );
    const actions = document.createElement('footer'); actions.className = 'dialog-actions';
    const save = document.createElement('button'); save.type = 'submit'; save.className = 'command-button primary'; save.textContent = destination ? '保存目的地' : '创建目的地';
    actions.append(save);
    if (destination) {
      const cancel = document.createElement('button'); cancel.type = 'button'; cancel.textContent = '取消编辑';
      cancel.addEventListener('click', () => { this.routeEditorId = null; void this.renderRoutes(); });
      actions.append(cancel);
    }
    form.append(actions);
    const updateProtocolFields = (): void => {
      const dimse = protocol.value === 'dimse';
      dimseFields.hidden = !dimse;
      stowFields.hidden = dimse;
      host.required = dimse; port.required = dimse; called.required = dimse; calling.required = dimse;
      stowUrl.required = !dimse;
      tls.disabled = !dimse;
    };
    protocol.addEventListener('change', updateProtocolFields);
    device.addEventListener('change', () => {
      const selected = this.devices.find((entry) => entry.id === device.value && entry.status === 'active');
      if (!selected || protocol.value !== 'dimse') return;
      host.value = selected.source_ip;
      called.value = selected.calling_ae_title;
      if (!name.value.trim()) name.value = `${selected.name} 目的地`;
    });
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const dimse = protocol.value === 'dimse';
      const input: RouteDestinationInput = {
        name: name.value.trim(), device_id: device.value || null, protocol: dimse ? 'dimse' : 'stow', enabled: enabled.checked,
        host: dimse ? host.value.trim() : undefined, port: dimse && port.value ? Number(port.value) : undefined,
        called_ae_title: dimse ? called.value.trim() : undefined, calling_ae_title: dimse ? calling.value.trim() : undefined,
        use_tls: dimse && tls.checked, stow_url: dimse ? undefined : stowUrl.value.trim(),
        auth_token: token.value.trim() || undefined, ca_pem: caPem.value.trim() || undefined,
      };
      void this.saveRouteForm(input, destination?.id);
    });
    updateProtocolFields();
    section.append(form);
    return section;
  }

  private async saveRouteForm(input: RouteDestinationInput, id?: string): Promise<void> {
    try {
      const destination = await saveRouteDestination(input, id);
      this.routeEditorId = null;
      this.showSuccess(id ? `目的地“${destination.name}”已保存。` : `目的地“${destination.name}”已创建，等待批准。`);
      await this.renderRoutes();
    } catch (error) { this.showError(errorMessage(error)); }
  }

  private async approveRoute(destination: RouteDestination): Promise<void> {
    try {
      await approveRouteDestination(destination.id);
      this.showSuccess(`目的地“${destination.name}”已批准。`);
      await this.renderRoutes();
    } catch (error) { this.showError(errorMessage(error)); }
  }

  private async testRoute(destination: RouteDestination): Promise<void> {
    try {
      const result = await testRouteDestination(destination.id);
      this.showSuccess(`目的地“${destination.name}”检查完成：${result.status === 'online' ? '在线' : '离线'}。`);
      await this.renderRoutes();
    } catch (error) { this.showError(errorMessage(error)); }
  }

  private async removeRoute(destination: RouteDestination): Promise<void> {
    if (!window.confirm(`确认删除 Router 目的地“${destination.name}”？关联规则和投递记录可能受到影响。`)) return;
    try {
      await deleteRouteDestination(destination.id);
      this.showSuccess(`目的地“${destination.name}”已删除。`);
      await this.renderRoutes();
    } catch (error) { this.showError(errorMessage(error)); }
  }

  private async saveRouteLink(destination: RouteDestination, deviceId: string | null): Promise<void> {
    try {
      const inheritingDimseIdentity = destination.protocol === 'dimse'
        && deviceId !== null
        && deviceId !== destination.device_id;
      await saveRouteDestination({
        name: destination.name, device_id: deviceId, protocol: destination.protocol, enabled: destination.enabled,
        host: inheritingDimseIdentity ? undefined : destination.host ?? undefined, port: destination.port ?? undefined,
        called_ae_title: inheritingDimseIdentity ? undefined : destination.called_ae_title ?? undefined, calling_ae_title: destination.calling_ae_title ?? undefined,
        use_tls: destination.use_tls, stow_url: destination.stow_url ?? undefined,
      }, destination.id);
      this.showSuccess(`目的地“${destination.name}”的设备关联已更新。`);
      await this.renderRoutes();
    } catch (error) { this.showError(errorMessage(error)); }
  }

  private async renderRetrieval(): Promise<void> {
    const generation = ++this.renderGeneration;
    [this.retrievalSources, this.retrievalJobs] = await Promise.all([
      listRetrievalSources(),
      listRetrievalJobs(),
    ]);
    if (generation !== this.renderGeneration || this.tab !== 'retrieval') return;
    const fragment = document.createDocumentFragment();
    const intro = document.createElement('p');
    intro.className = 'admin-section-note';
    intro.textContent = '仅管理员可配置已批准的外部 PACS。查询使用 Study Root C-FIND，拉取通过 C-MOVE 回到本机 AE；地址不会由浏览器直接连接。';
    fragment.append(intro);

    const sourceList = document.createElement('div');
    sourceList.className = 'admin-list retrieval-source-list';
    const candidates = this.devices.filter((device) => device.status === 'active');
    if (candidates.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'admin-empty';
      empty.textContent = '暂无已批准设备。先在“设备”页批准外部 PACS。';
      sourceList.append(empty);
    }
    for (const device of candidates) {
      const row = document.createElement('div');
      row.className = 'admin-row retrieval-source-row';
      const info = document.createElement('div');
      info.className = 'admin-row-info';
      const title = document.createElement('strong');
      title.textContent = device.name;
      const meta = document.createElement('span');
      meta.textContent = `${device.calling_ae_title} · ${device.source_ip}${device.modality_hint ? ` · ${device.modality_hint}` : ''}`;
      info.append(title, meta);
      const controls = document.createElement('div');
      controls.className = 'admin-row-actions retrieval-source-controls';
      const port = document.createElement('input');
      port.type = 'number'; port.min = '1'; port.max = '65535'; port.placeholder = 'DIMSE 端口';
      port.value = device.retrieval_port ? String(device.retrieval_port) : '11112';
      const tls = document.createElement('label');
      tls.className = 'admin-inline-check';
      const tlsInput = document.createElement('input'); tlsInput.type = 'checkbox'; tlsInput.checked = device.retrieval_use_tls;
      tls.append(tlsInput, document.createTextNode('TLS'));
      const toggle = document.createElement('button');
      toggle.type = 'button'; toggle.className = 'command-button';
      toggle.textContent = device.is_retrieval_source ? '停用检索' : '启用检索';
      toggle.addEventListener('click', () => void (async () => {
        try {
          await configureRetrievalSource(device.id, {
            enabled: !device.is_retrieval_source,
            port: Number(port.value) || null,
            use_tls: tlsInput.checked,
          });
          this.showSuccess(`${device.name} 检索源配置已更新`);
          await this.refresh();
        } catch (error) { this.showError(errorMessage(error)); }
      })());
      controls.append(port, tls, toggle);
      row.append(info, controls); sourceList.append(row);
    }
    fragment.append(sourceList);

    const form = document.createElement('form');
    form.className = 'retrieval-query-form';
    const source = document.createElement('select');
    source.required = true;
    for (const device of this.retrievalSources) {
      const option = document.createElement('option'); option.value = device.id; option.textContent = `${device.name}（${device.calling_ae_title}）`; source.append(option);
    }
    const patient = document.createElement('input'); patient.placeholder = '患者 ID（可选）';
    const modality = document.createElement('input'); modality.placeholder = '模态（如 CT）';
    const from = document.createElement('input'); from.type = 'date';
    const to = document.createElement('input'); to.type = 'date';
    const submit = document.createElement('button'); submit.type = 'submit'; submit.className = 'command-button'; submit.textContent = '查询外部检查';
    const label = (caption: string, input: HTMLElement) => { const wrapper = document.createElement('label'); wrapper.textContent = caption; wrapper.append(input); return wrapper; };
    form.append(label('来源', source), label('患者 ID', patient), label('模态', modality), label('起始日期', from), label('结束日期', to), submit);
    form.addEventListener('submit', (event) => { event.preventDefault(); void (async () => {
      try {
        this.retrievalResults = await queryRetrievalSource(source.value, { patient_id: patient.value || undefined, modality: modality.value || undefined, study_date_from: from.value || undefined, study_date_to: to.value || undefined });
        await this.renderRetrieval();
      } catch (error) { this.showError(errorMessage(error)); }
    })(); });
    fragment.append(form);
    await this.renderRetrievalResults(fragment, source.value);
    if (generation !== this.renderGeneration || this.tab !== 'retrieval') return;
    this.renderRetrievalJobs(fragment);
    this.body.replaceChildren(fragment);
    this.scheduleRetrievalPolling();
  }

  private async renderRetrievalResults(fragment: DocumentFragment, sourceId: string): Promise<void> {
    const list = document.createElement('div'); list.className = 'admin-list retrieval-results';
    if (this.retrievalResults.length === 0) { const empty = document.createElement('p'); empty.className = 'admin-empty'; empty.textContent = '填写条件并查询，结果将在此显示。'; list.append(empty); }
    for (const study of this.retrievalResults) {
      const row = document.createElement('div'); row.className = 'admin-row';
      const info = document.createElement('div'); info.className = 'admin-row-info';
      const title = document.createElement('strong'); title.textContent = study.patient_name || study.patient_id || '未命名患者';
      const meta = document.createElement('span'); meta.textContent = [study.study_date, study.accession_number, study.modalities, study.description].filter(Boolean).join(' · ');
      const uid = document.createElement('code'); uid.textContent = study.study_instance_uid;
      info.append(title, meta, uid);
      const pull = document.createElement('button'); pull.type = 'button'; pull.className = 'command-button'; pull.textContent = '拉取入库';
      pull.addEventListener('click', () => void (async () => {
        pull.disabled = true;
        try {
          await moveRetrievalStudy(sourceId, study.study_instance_uid);
          this.showSuccess('C-MOVE 拉取任务已创建，可在下方查看进度或取消');
          await this.refresh();
        }
        catch (error) { this.showError(errorMessage(error)); } finally { pull.disabled = false; }
      })());
      row.append(info, pull); list.append(row);
    }
    fragment.append(list);
  }

  private renderRetrievalJobs(fragment: DocumentFragment): void {
    const heading = document.createElement('h3');
    heading.className = 'retrieval-jobs-heading';
    heading.textContent = '拉取任务';
    fragment.append(heading);
    const list = document.createElement('div');
    list.className = 'admin-list retrieval-jobs';
    if (this.retrievalJobs.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'admin-empty';
      empty.textContent = '暂无拉取任务。';
      list.append(empty);
    }
    const statusLabels: Record<RetrievalJob['status'], string> = {
      queued: '排队中', running: '拉取中', succeeded: '已完成', failed: '失败', cancelled: '已取消',
    };
    for (const job of this.retrievalJobs) {
      const row = document.createElement('div');
      row.className = `admin-row retrieval-job retrieval-job-${job.status}`;
      const info = document.createElement('div');
      info.className = 'admin-row-info';
      const title = document.createElement('strong');
      title.textContent = job.payload.source_name || job.payload.source_ae_title || '外部 PACS';
      const status = document.createElement('span');
      status.className = 'retrieval-job-status';
      status.textContent = job.cancel_requested && job.status === 'running' ? '正在取消' : statusLabels[job.status];
      const uid = document.createElement('code');
      uid.textContent = job.payload.study_instance_uid || 'Study UID 未记录';
      const counts = document.createElement('span');
      const completed = job.result.completed ?? 0;
      const failed = job.result.failed ?? 0;
      const warning = job.result.warning ?? 0;
      counts.textContent = job.progress_total > 0
        ? `已处理 ${job.progress_completed}/${job.progress_total} · 成功 ${completed} · 失败 ${failed} · 警告 ${warning}`
        : '等待远端返回子操作计数';
      info.append(title, status, uid, counts);
      if (job.error_message && job.status === 'failed') {
        const error = document.createElement('span');
        error.className = 'retrieval-job-error';
        error.textContent = job.error_message;
        info.append(error);
      }
      const actions = document.createElement('div');
      actions.className = 'admin-row-actions';
      if (job.status === 'queued' || job.status === 'running') {
        const cancel = document.createElement('button');
        cancel.type = 'button';
        cancel.className = 'command-button danger';
        cancel.textContent = job.cancel_requested ? '取消请求已发送' : '取消拉取';
        cancel.disabled = job.cancel_requested;
        cancel.addEventListener('click', () => void (async () => {
          cancel.disabled = true;
          try {
            await cancelRetrievalJob(job.id);
            this.showSuccess('已发送取消请求');
            await this.refresh();
          } catch (error) {
            this.showError(errorMessage(error));
            cancel.disabled = false;
          }
        })());
        actions.append(cancel);
      }
      row.append(info, actions);
      list.append(row);
    }
    fragment.append(list);
  }

  private scheduleRetrievalPolling(): void {
    this.stopRetrievalPolling();
    const active = this.retrievalJobs.some((job) => job.status === 'queued' || job.status === 'running');
    if (!active || !this.dialog.open || this.tab !== 'retrieval') return;
    this.retrievalPollingTimer = window.setTimeout(() => {
      this.retrievalPollingTimer = null;
      if (this.dialog.open && this.tab === 'retrieval') {
        void this.refresh().finally(() => this.scheduleRetrievalPolling());
      }
    }, 1_500);
  }

  private stopRetrievalPolling(): void {
    if (this.retrievalPollingTimer != null) window.clearTimeout(this.retrievalPollingTimer);
    this.retrievalPollingTimer = null;
  }

  private activeDevices(): DicomDevice[] {
    return this.devices.filter((device) => device.status === 'active');
  }

  private deviceOptions(selectedId: string | null, placeholder: string): HTMLSelectElement {
    const select = document.createElement('select');
    const placeholderOption = document.createElement('option');
    placeholderOption.value = '';
    placeholderOption.textContent = placeholder;
    select.append(placeholderOption);
    const options = [...this.activeDevices()];
    const selected = selectedId ? this.devices.find((device) => device.id === selectedId) : undefined;
    if (selected && selected.status !== 'active') options.push(selected);
    for (const device of options) {
      const option = document.createElement('option');
      option.value = device.id;
      option.textContent = `${device.name}（${device.calling_ae_title}）${device.status === 'active' ? '' : ` · ${device.status === 'pending' ? '待批准' : '已禁用'}`}`;
      if (device.id === selectedId) option.selected = true;
      if (device.id === selectedId && device.status !== 'active') option.disabled = true;
      select.append(option);
    }
    return select;
  }

  private async renderDevices(): Promise<void> {
    const generation = ++this.renderGeneration;
    const fragment = document.createDocumentFragment();

    const form = document.createElement('form');
    form.className = 'admin-device-form';
    const fields: Array<[string, string, string, string]> = [
      ['device-name', '名称', '如：CT 室西门子', 'text'],
      ['device-ae', 'AE Title', '如：CTROOM1', 'text'],
      ['device-ip', '来源 IP', '如：192.168.1.50', 'text'],
      ['device-modality', '模态提示（可选）', 'CT / MR / DR', 'text'],
    ];
    for (const [id, label, placeholder, type] of fields) {
      const wrapper = document.createElement('label');
      wrapper.textContent = label;
      const input = document.createElement('input');
      input.type = type;
      input.id = id;
      input.placeholder = placeholder;
      wrapper.append(input);
      form.append(wrapper);
    }
    const register = document.createElement('button');
    register.type = 'submit';
    register.className = 'command-button';
    register.textContent = '注册设备';
    form.append(register);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      void this.register();
    });
    fragment.append(form);

    const list = document.createElement('div');
    list.className = 'admin-list';
    if (this.devices.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'admin-empty';
      empty.textContent = '暂无设备。设备可由 DIMSE 入站自动发现，或在上方手动注册。';
      list.append(empty);
    }
    for (const device of this.devices) {
      const row = document.createElement('div');
      row.className = 'admin-row';
      const info = document.createElement('div');
      info.className = 'admin-row-info';
      const title = document.createElement('strong');
      title.textContent = device.name;
      const meta = document.createElement('span');
      meta.textContent = [
        device.calling_ae_title,
        device.source_ip,
        device.modality_hint ?? '',
        `${device.linked_series_count} 个关联序列`,
      ].filter(Boolean).join(' · ');
      info.append(title, meta);
      const status = document.createElement('span');
      status.className = 'admin-status';
      status.dataset.status = device.status;
      status.textContent = { pending: '待批准', active: '已启用', disabled: '已禁用' }[device.status] ?? device.status;
      const actions = document.createElement('div');
      actions.className = 'admin-row-actions';
      if (device.status === 'pending') {
        const approve = document.createElement('button');
        approve.type = 'button';
        approve.className = 'command-button';
        approve.textContent = '批准';
        approve.addEventListener('click', () => void this.approve(device));
        actions.append(approve);
      }
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'command-button';
      toggle.textContent = device.status === 'disabled' ? '启用' : '禁用';
      if (device.status === 'pending') toggle.disabled = true;
      else toggle.addEventListener('click', () => void this.toggleStatus(device));
      actions.append(toggle);
      row.append(info, status, actions);
      list.append(row);
    }
    fragment.append(list);
    if (generation !== this.renderGeneration) return;
    this.body.replaceChildren(fragment);
  }

  private async register(): Promise<void> {
    const name = element<HTMLInputElement>('device-name').value.trim();
    const ae = element<HTMLInputElement>('device-ae').value.trim();
    const ip = element<HTMLInputElement>('device-ip').value.trim();
    const modality = element<HTMLInputElement>('device-modality').value.trim() || null;
    if (!name || !ae || !ip) {
      this.showError('名称、AE Title 与来源 IP 不能为空');
      return;
    }
    this.clearError();
    try {
      await registerDevice(name, ae, ip, modality);
      await this.refresh();
    } catch (error) {
      this.showError(errorMessage(error));
    }
  }

  private async approve(device: DicomDevice): Promise<void> {
    this.clearError();
    try {
      await approveDevice(device.id, device.name, device.modality_hint);
      await this.refresh();
    } catch (error) {
      this.showError(errorMessage(error));
    }
  }

  private async toggleStatus(device: DicomDevice): Promise<void> {
    this.clearError();
    try {
      await setDeviceStatus(device.id, device.status === 'disabled' ? 'active' : 'disabled');
      await this.refresh();
    } catch (error) {
      this.showError(errorMessage(error));
    }
  }

  private async renderSources(): Promise<void> {
    const generation = ++this.renderGeneration;
    const fragment = document.createDocumentFragment();
    const activeDevices = this.activeDevices();
    if (activeDevices.length === 0) {
      const hint = document.createElement('p');
      hint.className = 'admin-empty';
      hint.textContent = '还没有已启用的设备。请先在「设备」页注册并批准设备，再来归属历史序列。';
      fragment.append(hint);
      if (generation !== this.renderGeneration) return;
      this.body.replaceChildren(fragment);
      return;
    }

    const bulk = document.createElement('div');
    bulk.className = 'admin-bulk';
    const bulkLabel = document.createElement('span');
    bulkLabel.textContent = '批量归属本页全部序列到：';
    const bulkSelect = this.deviceOptions(null, '选择设备');
    const bulkButton = document.createElement('button');
    bulkButton.type = 'button';
    bulkButton.className = 'command-button';
    bulkButton.textContent = '归属本页';
    bulkButton.addEventListener('click', () => void this.bulkResolve(bulkSelect.value));
    bulk.append(bulkLabel, bulkSelect, bulkButton);
    fragment.append(bulk);

    let entries: SeriesSourceEntry[] = [];
    try {
      entries = await listSeriesSources(true, 50, this.sourcesOffset);
    } catch (error) {
      this.showError(errorMessage(error));
      return;
    }
    const list = document.createElement('div');
    list.className = 'admin-list';
    if (entries.length === 0 && this.sourcesOffset === 0) {
      const empty = document.createElement('p');
      empty.className = 'admin-empty';
      empty.textContent = '当前没有来源异常。';
      list.append(empty);
    }
    for (const entry of entries) {
      const row = document.createElement('div');
      row.className = 'admin-row';
      const info = document.createElement('div');
      info.className = 'admin-row-info';
      const title = document.createElement('strong');
      title.textContent = entry.patient_name || entry.patient_id;
      const meta = document.createElement('span');
      meta.textContent = [
        entry.modality ?? '',
        entry.description ?? '',
        `${entry.instance_count} 帧`,
      ].filter(Boolean).join(' · ');
      info.append(title, meta);
      const status = document.createElement('span');
      status.className = 'admin-status';
      status.dataset.status = 'pending';
      status.textContent = SOURCE_STATUS_LABELS[entry.source_status] ?? entry.source_status;
      const actions = document.createElement('div');
      actions.className = 'admin-row-actions';
      const select = this.deviceOptions(null, '归属到设备');
      const resolve = document.createElement('button');
      resolve.type = 'button';
      resolve.className = 'command-button';
      resolve.textContent = '归属';
      resolve.addEventListener('click', () => void this.resolve(entry.series_uid, select.value));
      actions.append(select, resolve);
      row.append(info, status, actions);
      list.append(row);
    }
    fragment.append(list);

    const pager = document.createElement('div');
    pager.className = 'admin-pager';
    const previous = document.createElement('button');
    previous.type = 'button';
    previous.className = 'command-button';
    previous.textContent = '上一页';
    previous.disabled = this.sourcesOffset === 0;
    previous.addEventListener('click', () => {
      this.sourcesOffset = Math.max(0, this.sourcesOffset - 50);
      void this.renderSources();
    });
    const next = document.createElement('button');
    next.type = 'button';
    next.className = 'command-button';
    next.textContent = '下一页';
    next.disabled = entries.length < 50;
    next.addEventListener('click', () => {
      this.sourcesOffset += 50;
      void this.renderSources();
    });
    pager.append(previous, next);
    fragment.append(pager);
    if (generation !== this.renderGeneration) return;
    this.body.replaceChildren(fragment);
  }

  private async resolve(seriesUid: string, deviceId: string): Promise<void> {
    if (!deviceId) {
      this.showError('请先选择归属设备');
      return;
    }
    this.clearError();
    try {
      await resolveSeriesSource(seriesUid, deviceId);
      await this.renderSources();
    } catch (error) {
      this.showError(errorMessage(error));
    }
  }

  private async bulkResolve(deviceId: string): Promise<void> {
    if (!deviceId) {
      this.showError('请先选择归属设备');
      return;
    }
    if (!window.confirm('将本页全部待归属序列归属到该设备？序列来源将标记为可信。')) return;
    this.clearError();
    const entries = await listSeriesSources(true, 50, this.sourcesOffset);
    let succeeded = 0;
    const failures: string[] = [];
    for (const entry of entries) {
      try {
        await resolveSeriesSource(entry.series_uid, deviceId);
        succeeded += 1;
      } catch (error) {
        failures.push(`${entry.patient_name || entry.patient_id}: ${errorMessage(error)}`);
      }
    }
    if (failures.length > 0) {
      this.showError(`成功 ${succeeded} / ${entries.length}，失败：${failures.slice(0, 3).join('；')}`);
    }
    await this.renderSources();
  }

  private async renderGrants(): Promise<void> {
    const generation = ++this.renderGeneration;
    const fragment = document.createDocumentFragment();
    const activeDevices = this.activeDevices();
    const list = document.createElement('div');
    list.className = 'admin-list';
    if (this.users.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'admin-empty';
      empty.textContent = '暂无用户。';
      list.append(empty);
    }
    for (const user of this.users) {
      const row = document.createElement('div');
      row.className = 'admin-row admin-grant-row';
      const info = document.createElement('div');
      info.className = 'admin-row-info';
      const title = document.createElement('strong');
      title.textContent = user.display_name || user.username;
      const meta = document.createElement('span');
      meta.textContent = `${user.username} · ${user.role}${user.is_active ? '' : ' · 已停用'}`;
      info.append(title, meta);
      row.append(info);

      const grantBox = document.createElement('div');
      grantBox.className = 'admin-grant-box';
      if (activeDevices.length === 0) {
        const hint = document.createElement('span');
        hint.textContent = '无已启用设备可授权';
        grantBox.append(hint);
      } else {
        let grants: string[] = [];
        try {
          grants = await listUserDeviceGrants(user.id);
        } catch (error) {
          this.showError(errorMessage(error));
        }
        const granted = new Set(grants);
        for (const device of activeDevices) {
          const label = document.createElement('label');
          const checkbox = document.createElement('input');
          checkbox.type = 'checkbox';
          checkbox.value = device.id;
          checkbox.checked = granted.has(device.id);
          label.append(checkbox, document.createTextNode(`${device.name}（${device.calling_ae_title}）`));
          grantBox.append(label);
        }
        const save = document.createElement('button');
        save.type = 'button';
        save.className = 'command-button';
        save.textContent = '保存授权';
        save.addEventListener('click', () => {
          const checked = Array.from(
            grantBox.querySelectorAll<HTMLInputElement>('input[type="checkbox"]:checked'),
          ).map((checkbox) => checkbox.value);
          void this.saveGrants(user, checked);
        });
        grantBox.append(save);
      }
      row.append(grantBox);
      list.append(row);
    }
    fragment.append(list);
    if (generation !== this.renderGeneration) return;
    this.body.replaceChildren(fragment);
  }

  private async saveGrants(user: AdminUser, deviceIds: string[]): Promise<void> {
    this.clearError();
    const label = user.display_name || user.username;
    if (deviceIds.length === 0) {
      const confirmed = window.confirm(
        `未勾选任何设备，保存将清空「${label}」的全部设备授权。确认继续？`,
      );
      if (!confirmed) return;
    }
    try {
      await replaceUserDeviceGrants(user.id, deviceIds);
      this.showSuccess(`已保存「${label}」的授权（${deviceIds.length} 台设备）。`);
      await this.renderGrants();
    } catch (error) {
      this.showError(errorMessage(error));
    }
  }

  private async renderAccounts(): Promise<void> {
    const generation = ++this.renderGeneration;
    const fragment = document.createDocumentFragment();
    const form = document.createElement('form');
    form.className = 'admin-account-form';
    const username = accountInput('账号', '小写字母、数字、. _ -', 'text');
    username.input.autocomplete = 'off';
    const displayName = accountInput('姓名', '医生姓名', 'text');
    const password = accountInput('临时密码', '至少 12 位，不能包含用户名', 'password');
    password.input.autocomplete = 'new-password';
    const roleLabel = document.createElement('label');
    roleLabel.append(document.createTextNode('角色'));
    const role = roleSelect('radiologist');
    roleLabel.append(role);
    const create = document.createElement('button');
    create.type = 'submit';
    create.className = 'command-button';
    create.textContent = '创建账号';
    form.append(username.label, displayName.label, roleLabel, password.label, create);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      void this.createAccount(
        username.input.value,
        displayName.input.value,
        role.value,
        password.input.value,
      );
    });
    fragment.append(form);

    const permissionRows = await Promise.all(this.users.map(async (user) => ({
      user,
      permissions: await listUserPermissions(user.id),
    })));
    const list = document.createElement('div');
    list.className = 'admin-list admin-account-list';
    for (const { user, permissions } of permissionRows) {
      const row = document.createElement('div');
      row.className = 'admin-row admin-account-row';
      const info = document.createElement('div');
      info.className = 'admin-row-info';
      const title = document.createElement('strong');
      title.textContent = user.display_name || user.username;
      const meta = document.createElement('span');
      meta.textContent = `${user.username} · ${user.is_active ? '已启用' : '已停用'}${user.must_change_password ? ' · 待首次改密' : ''}`;
      info.append(title, meta);

      const controls = document.createElement('div');
      controls.className = 'admin-account-controls';
      const display = document.createElement('input');
      display.type = 'text';
      display.value = user.display_name ?? '';
      display.placeholder = '姓名';
      display.setAttribute('aria-label', `${user.username} 姓名`);
      const selectedRole = roleSelect(user.role);
      selectedRole.setAttribute('aria-label', `${user.username} 角色`);
      const reviewLabel = document.createElement('label');
      reviewLabel.className = 'admin-review-permission';
      const review = document.createElement('input');
      review.type = 'checkbox';
      review.checked = permissions.includes('review_report');
      review.disabled = !['admin', 'radiologist'].includes(user.role);
      reviewLabel.append(review, document.createTextNode('可审核报告'));
      const abnormalLabel = document.createElement('label');
      abnormalLabel.className = 'admin-review-permission';
      const abnormal = document.createElement('input');
      abnormal.type = 'checkbox';
      abnormal.checked = permissions.includes('view_abnormal_studies');
      abnormal.disabled = !['admin', 'radiologist', 'technician'].includes(user.role);
      abnormalLabel.append(abnormal, document.createTextNode('可查看异常 Study'));
      const save = actionButton('保存', () => void this.saveAccount(
        user, display.value, selectedRole.value, review.checked, abnormal.checked,
      ));
      const toggle = actionButton(user.is_active ? '停用' : '启用', () => void this.toggleAccount(user));
      controls.append(display, selectedRole, reviewLabel, abnormalLabel, save, toggle);
      row.append(info, controls);
      list.append(row);
    }
    if (!this.users.length) {
      const empty = document.createElement('p'); empty.className = 'admin-empty'; empty.textContent = '暂无账号。'; list.append(empty);
    }
    fragment.append(list);
    if (generation !== this.renderGeneration) return;
    this.body.replaceChildren(fragment);
  }

  private async createAccount(
    username: string,
    displayName: string,
    role: string,
    temporaryPassword: string,
  ): Promise<void> {
    try {
      await createUser({
        username: username.trim(),
        displayName: displayName.trim() || null,
        role,
        temporaryPassword,
      });
      this.showSuccess(`账号 ${username.trim()} 已创建，首次登录必须修改密码。`);
      this.users = await listUsers();
      await this.renderAccounts();
    } catch (error) { this.showError(errorMessage(error)); }
  }

  private async saveAccount(
    user: AdminUser,
    displayName: string,
    role: string,
    reviewReport: boolean,
    viewAbnormalStudies: boolean,
  ): Promise<void> {
    try {
      await updateUser(user.id, { displayName: displayName.trim() || null, role });
      const canReview = ['admin', 'radiologist'].includes(role) && reviewReport;
      const canViewAbnormal = ['admin', 'radiologist', 'technician'].includes(role) && viewAbnormalStudies;
      const permissions = [canReview ? 'review_report' : null, canViewAbnormal ? 'view_abnormal_studies' : null]
        .filter((value): value is string => value != null);
      await replaceUserPermissions(user.id, permissions);
      this.showSuccess(`已保存 ${user.username} 的角色与临床权限。`);
      this.users = await listUsers();
      await this.renderAccounts();
    } catch (error) { this.showError(errorMessage(error)); }
  }

  private async toggleAccount(user: AdminUser): Promise<void> {
    if (user.is_active && !window.confirm(`确认停用账号 ${user.username}？其会话将被吊销。`)) return;
    try {
      await updateUser(user.id, { isActive: !user.is_active });
      this.showSuccess(`账号 ${user.username} 已${user.is_active ? '停用' : '启用'}。`);
      this.users = await listUsers();
      await this.renderAccounts();
    } catch (error) { this.showError(errorMessage(error)); }
  }

  private renderPasswordResetRequests(): void {
    const generation = ++this.renderGeneration;
    const fragment = document.createDocumentFragment();
    const intro = document.createElement('p');
    intro.className = 'admin-section-note';
    intro.textContent = '用户在登录页提交希望使用的新密码。管理员只能批准或拒绝，无法查看或修改密码内容。';
    fragment.append(intro);
    const list = document.createElement('div');
    list.className = 'admin-list password-reset-list';
    for (const request of this.passwordResetRequests) {
      const row = document.createElement('div');
      row.className = 'admin-row';
      const info = document.createElement('div');
      info.className = 'admin-row-info';
      const title = document.createElement('strong');
      title.textContent = request.display_name || request.username;
      const meta = document.createElement('span');
      meta.textContent = `${request.username} · 申请于 ${formatDateTime(request.requested_at)}`;
      info.append(title, meta);
      const status = document.createElement('span');
      status.className = 'admin-status';
      status.dataset.status = 'pending';
      status.textContent = '待审核';
      const actions = document.createElement('div');
      actions.className = 'admin-row-actions';
      const reject = actionButton('拒绝', () => void this.reviewPasswordReset(request, false));
      const approve = actionButton('批准重置', () => void this.reviewPasswordReset(request, true));
      approve.classList.add('primary');
      actions.append(reject, approve);
      row.append(info, status, actions);
      list.append(row);
    }
    if (!this.passwordResetRequests.length) {
      const empty = document.createElement('p');
      empty.className = 'admin-empty';
      empty.textContent = '暂无待审核的密码重置申请。';
      list.append(empty);
    }
    fragment.append(list);
    if (generation !== this.renderGeneration) return;
    this.body.replaceChildren(fragment);
  }

  private async reviewPasswordReset(request: PasswordResetRequest, approve: boolean): Promise<void> {
    const action = approve ? '批准' : '拒绝';
    if (!window.confirm(`${action} ${request.username} 的密码重置申请？`)) return;
    try {
      await reviewPasswordResetRequest(request.id, approve);
      this.showSuccess(approve
        ? `已批准 ${request.username} 的申请，新密码现已生效。`
        : `已拒绝 ${request.username} 的申请，原密码保持不变。`);
      this.passwordResetRequests = await listPasswordResetRequests();
      this.renderPasswordResetRequests();
    } catch (error) { this.showError(errorMessage(error)); }
  }

  private async renderWorkload(dateFrom?: string, dateTo?: string): Promise<void> {
    const generation = ++this.renderGeneration;
    const today = localDate(new Date());
    const monthStart = `${today.slice(0, 8)}01`;
    const from = dateFrom ?? monthStart;
    const to = dateTo ?? today;
    const fragment = document.createDocumentFragment();
    const filters = document.createElement('form');
    filters.className = 'admin-workload-filters';
    const fromField = dateField('起始日期', from);
    const toField = dateField('结束日期', to);
    const query = actionButton('查询', () => void this.renderWorkload(fromField.input.value, toField.input.value));
    query.type = 'submit';
    filters.append(fromField.label, toField.label, query);
    filters.addEventListener('submit', (event) => {
      event.preventDefault();
      void this.renderWorkload(fromField.input.value, toField.input.value);
    });
    fragment.append(filters);

    let rows: WorkloadRow[];
    try {
      rows = await workloadReport(from, to);
    } catch (error) {
      this.showError(errorMessage(error));
      return;
    }
    const actions = document.createElement('div');
    actions.className = 'admin-workload-summary';
    const summary = document.createElement('span');
    summary.textContent = `${from} 至 ${to} · ${rows.length} 名员工`;
    const exportButton = actionButton('导出 CSV', () => exportWorkloadCsv(rows, from, to));
    actions.append(summary, exportButton);
    fragment.append(actions);

    const wrap = document.createElement('div');
    wrap.className = 'admin-workload-table-wrap';
    const table = document.createElement('table');
    table.className = 'admin-workload-table';
    table.innerHTML = `<thead><tr><th>人员</th><th>角色</th><th>草稿</th><th>待审核</th><th>审核中</th><th>已签发状态</th><th>签发版本</th><th>完成审核</th><th>被审核修改</th><th>申请单</th></tr></thead>`;
    const body = document.createElement('tbody');
    for (const row of rows) {
      const tr = document.createElement('tr');
      for (const value of [
        row.display_name || row.username,
        row.role === 'radiologist' ? '医生' : '技师',
        row.draft_reports,
        row.submitted_reports,
        row.under_review_reports,
        row.signed_status_reports,
        row.signed_reports,
        row.reviews_completed,
        row.reviewer_modifications,
        row.exam_requests_created,
      ]) {
        const td = document.createElement('td'); td.textContent = String(value); tr.append(td);
      }
      body.append(tr);
    }
    if (!rows.length) {
      const empty = document.createElement('tr');
      const td = document.createElement('td'); td.colSpan = 10; td.className = 'admin-empty'; td.textContent = '当前机构没有医生或技师账号。';
      empty.append(td); body.append(empty);
    }
    table.append(body); wrap.append(table); fragment.append(wrap);
    if (generation !== this.renderGeneration) return;
    this.body.replaceChildren(fragment);
  }

  private async renderReportTemplates(): Promise<void> {
    const generation = ++this.renderGeneration;
    const previousListScrollTop = this.body.querySelector<HTMLElement>('.admin-template-list')?.scrollTop ?? 0;
    try {
      this.reportTemplates = await listAdminReportTemplates();
      if (!this.selectedReportTemplate || !this.reportTemplates.some((item) => item.id === this.selectedReportTemplate?.id)) {
        this.selectedReportTemplate = this.reportTemplates.find((item) => item.status === 'active') ?? this.reportTemplates[0] ?? null;
      } else {
        this.selectedReportTemplate = this.reportTemplates.find((item) => item.id === this.selectedReportTemplate?.id) ?? null;
      }
      this.reportTemplateVersions = this.selectedReportTemplate
        ? await listAdminReportTemplateVersions(this.selectedReportTemplate.id)
        : [];
    } catch (error) {
      this.showError(errorMessage(error));
      return;
    }
    const fragment = document.createDocumentFragment();
    const note = document.createElement('p');
    note.className = 'admin-section-note';
    note.textContent = '模板来自公开专业报告结构的本地重组版本。发布前请由本机构放射科确认字段、术语、必填项和危急值流程；模板不会自动改变历史报告。';
    fragment.append(note);
    const shell = document.createElement('div'); shell.className = 'admin-template-shell';
    const list = document.createElement('div'); list.className = 'admin-template-list';
    for (const template of this.reportTemplates) {
      const button = document.createElement('button'); button.type = 'button'; button.className = 'admin-template-list-item';
      button.classList.toggle('active', template.id === this.selectedReportTemplate?.id);
      const title = document.createElement('strong'); title.textContent = template.name;
      const meta = document.createElement('span'); meta.textContent = `${template.modality} · v${template.version} · ${templateStatusLabel(template.status)}`;
      button.append(title, meta); button.addEventListener('click', () => {
        this.selectedReportTemplate = template; void this.renderReportTemplates();
      });
      list.append(button);
    }
    if (!this.reportTemplates.length) { const empty = document.createElement('p'); empty.className = 'admin-empty'; empty.textContent = '暂无报告模板。'; list.append(empty); }
    shell.append(list);
    if (this.selectedReportTemplate) shell.append(this.reportTemplateEditor(this.selectedReportTemplate));
    else { const empty = document.createElement('p'); empty.className = 'admin-empty'; empty.textContent = '请选择模板。'; shell.append(empty); }
    fragment.append(shell);
    if (generation !== this.renderGeneration || this.tab !== 'report-templates') return;
    this.body.replaceChildren(fragment);
    const renderedList = this.body.querySelector<HTMLElement>('.admin-template-list');
    if (renderedList) renderedList.scrollTop = previousListScrollTop;
  }

  private reportTemplateEditor(template: ReportTemplate): HTMLElement {
    const panel = document.createElement('section'); panel.className = 'admin-template-editor';
    const heading = document.createElement('div'); heading.className = 'admin-panel-heading';
    const copy = document.createElement('div');
    const title = document.createElement('h3'); title.textContent = template.name;
    const source = document.createElement('p'); source.className = 'admin-template-source';
    const sourceValue = template.source?.source_url;
    source.textContent = `${template.source?.organization ?? '本地模板'} · ${template.source?.derived_from ?? '未记录来源'}${sourceValue ? ` · ${sourceValue}` : ''}`;
    copy.append(title, source); heading.append(copy);
    const badge = document.createElement('span'); badge.className = 'admin-status'; badge.dataset.status = template.status ?? 'active'; badge.textContent = templateStatusLabel(template.status); heading.append(badge); panel.append(heading);
    const form = document.createElement('form'); form.className = 'admin-template-form';
    const name = accountInput('模板名称', '不超过 120 个字符', 'text'); name.input.value = template.name;
    const bodyPart = accountInput('部位标识', '如 chest / head / abdomen', 'text'); bodyPart.input.value = template.body_part ?? '';
    const fieldMap = document.createElement('div'); fieldMap.className = 'admin-template-field-map';
    for (const section of template.structure.sections) {
      const group = document.createElement('section');
      const groupTitle = document.createElement('strong'); groupTitle.textContent = section.title;
      const fields = document.createElement('div');
      for (const field of section.fields) {
        const pill = document.createElement('span'); pill.textContent = `${field.label}${field.required ? ' *' : ''}`; fields.append(pill);
      }
      group.append(groupTitle, fields); fieldMap.append(group);
    }
    const json = document.createElement('textarea'); json.className = 'admin-template-json'; json.rows = 18; json.value = JSON.stringify(template.structure, null, 2); json.spellcheck = false; json.setAttribute('aria-label', '模板结构 JSON');
    const advanced = document.createElement('details'); advanced.className = 'admin-template-advanced';
    const advancedSummary = document.createElement('summary'); advancedSummary.textContent = '高级结构编辑（JSON）';
    advanced.append(advancedSummary, labelled('修改后先保存草稿，再经科室确认发布', json));
    const actions = document.createElement('div'); actions.className = 'admin-row-actions';
    const save = actionButton('保存草稿', () => void this.saveReportTemplate(template, name.input.value, bodyPart.input.value, json.value)); save.classList.add('primary');
    actions.append(save);
    if (template.draft_exists) { const publish = actionButton('发布草稿', () => void this.publishReportTemplate(template)); publish.classList.add('primary'); actions.append(publish); }
    if (template.status !== 'archived') actions.append(actionButton('归档', () => void this.archiveReportTemplate(template)));
    form.append(name.label, bodyPart.label, fieldMap, advanced, actions);
    panel.append(form);
    const history = document.createElement('details'); history.className = 'admin-template-history';
    const summary = document.createElement('summary'); summary.textContent = `版本历史（${this.reportTemplateVersions.length}）`; history.append(summary);
    for (const version of this.reportTemplateVersions) { const item = document.createElement('div'); item.textContent = `v${version.version} · ${formatDateTime(version.created_at)}${version.created_by ? ` · 用户 ${version.created_by}` : ' · 内置基线'}`; history.append(item); }
    panel.append(history); return panel;
  }

  private async saveReportTemplate(template: ReportTemplate, name: string, bodyPart: string, raw: string): Promise<void> {
    let structure: ReportTemplate['structure'];
    try { structure = JSON.parse(raw) as ReportTemplate['structure']; } catch { this.showError('模板结构 JSON 无法解析'); return; }
    try {
      await saveAdminReportTemplate({ templateId: template.id, name: name.trim(), bodyPart: bodyPart.trim() || null, structure, source: template.source ?? {} });
      this.showSuccess(`模板「${name.trim()}」已保存为草稿，审核确认后再发布。`);
      await this.renderReportTemplates();
    } catch (error) { this.showError(errorMessage(error)); }
  }

  private async publishReportTemplate(template: ReportTemplate): Promise<void> {
    if (!window.confirm(`发布「${template.name}」的新版本？发布后新建报告会使用它，历史报告不受影响。`)) return;
    try { await publishAdminReportTemplate(template.id); this.showSuccess(`模板「${template.name}」已发布。`); await this.renderReportTemplates(); }
    catch (error) { this.showError(errorMessage(error)); }
  }

  private async archiveReportTemplate(template: ReportTemplate): Promise<void> {
    if (!window.confirm(`归档「${template.name}」？归档后医生不会再看到它，但历史报告仍可查看。`)) return;
    try { await archiveAdminReportTemplate(template.id); this.selectedReportTemplate = null; this.showSuccess(`模板「${template.name}」已归档。`); await this.renderReportTemplates(); }
    catch (error) { this.showError(errorMessage(error)); }
  }

  private async renderSettings(): Promise<void> {
    const generation = ++this.renderGeneration;
    const settings = await getInstitutionSettings();
    const llm: InstitutionLlmSettings = settings.llm ?? {
      enabled: false,
      provider: 'openai_compatible',
      base_url: null,
      model: null,
      api_key_configured: false,
      api_key_hint: null,
    };
    const fragment = document.createDocumentFragment();
    const stack = document.createElement('div');
    stack.className = 'admin-settings-stack';
    const panel = document.createElement('section');
    panel.className = 'admin-settings-panel';
    const heading = document.createElement('div');
    heading.className = 'admin-settings-copy';
    const title = document.createElement('strong');
    title.textContent = '报告审核闭环';
    const description = document.createElement('span');
    description.textContent = '开启后，医生提交的报告必须经具备审核权限的医生审核通过才能签发。关闭时保留直接签发，适合单医生或演示环境。';
    heading.append(title, description);

    const switchLabel = document.createElement('label');
    switchLabel.className = 'admin-switch';
    const toggle = document.createElement('input');
    toggle.type = 'checkbox';
    toggle.checked = settings.review_required;
    toggle.setAttribute('role', 'switch');
    toggle.setAttribute('aria-label', '启用报告审核闭环');
    const track = document.createElement('span');
    track.className = 'admin-switch-track';
    const state = document.createElement('span');
    state.className = 'admin-switch-state';
    state.textContent = toggle.checked ? '已开启' : '已关闭';
    toggle.addEventListener('change', () => void this.saveReviewRequired(toggle, state));
    switchLabel.append(toggle, track, state);
    panel.append(heading, switchLabel);

    const llmPanel = document.createElement('section');
    llmPanel.className = 'admin-settings-panel admin-settings-form-panel';
    const llmHeading = document.createElement('div');
    llmHeading.className = 'admin-settings-copy';
    const llmTitle = document.createElement('strong');
    llmTitle.textContent = '报告语言助手（LLM）';
    const llmDescription = document.createElement('span');
    llmDescription.textContent = '医生在报告窗口主动触发后，将结构化字段整理成自然语言候选。密钥只保存在服务端加密字段中。';
    llmHeading.append(llmTitle, llmDescription);

    const form = document.createElement('form');
    form.className = 'admin-settings-form';
    const enabledLabel = document.createElement('label');
    enabledLabel.className = 'admin-settings-toggle-row';
    const enabled = document.createElement('input');
    enabled.type = 'checkbox'; enabled.checked = llm.enabled;
    const enabledText = document.createElement('span'); enabledText.textContent = '启用机构 LLM';
    const enabledState = document.createElement('em');
    const updateEnabledState = () => { enabledState.textContent = enabled.checked ? '待保存 · 将允许医生使用' : '已关闭'; };
    updateEnabledState(); enabled.addEventListener('change', updateEnabledState);
    enabledLabel.append(enabled, enabledText, enabledState);

    const provider = document.createElement('select');
    provider.innerHTML = '<option value="openai_compatible">OpenAI-compatible</option>';
    provider.value = llm.provider || 'openai_compatible';
    provider.setAttribute('aria-label', 'LLM provider');
    const baseUrl = document.createElement('input');
    baseUrl.type = 'url'; baseUrl.required = true; baseUrl.placeholder = 'https://api.deepseek.com';
    baseUrl.value = llm.base_url ?? '';
    baseUrl.setAttribute('aria-label', 'LLM Base URL');
    const model = document.createElement('input');
    model.type = 'text'; model.required = true; model.maxLength = 128;
    model.placeholder = 'deepseek-chat'; model.value = llm.model ?? '';
    model.setAttribute('aria-label', 'LLM 模型');
    const apiKey = document.createElement('input');
    apiKey.type = 'password'; apiKey.autocomplete = 'new-password';
    apiKey.placeholder = llm.api_key_configured ? `已配置（${llm.api_key_hint ?? '密钥已隐藏'}），留空保持不变` : '输入 provider API key';
    apiKey.setAttribute('aria-label', 'LLM API key');
    const clearKeyLabel = document.createElement('label');
    clearKeyLabel.className = 'admin-settings-check-row';
    const clearKey = document.createElement('input'); clearKey.type = 'checkbox';
    const clearKeyText = document.createElement('span'); clearKeyText.textContent = '清除已保存密钥';
    clearKeyLabel.append(clearKey, clearKeyText);
    const field = (labelText: string, control: HTMLElement, hint?: string) => {
      const label = document.createElement('label'); label.className = 'admin-settings-field';
      const caption = document.createElement('span'); caption.textContent = labelText;
      label.append(caption, control);
      if (hint) { const note = document.createElement('small'); note.textContent = hint; label.append(note); }
      return label;
    };
    const status = document.createElement('span'); status.className = 'admin-settings-llm-status';
    const updateStatus = () => { status.textContent = enabled.checked ? (llm.api_key_configured || apiKey.value.trim() ? '可保存并启用' : '缺少 API key') : '已关闭'; };
    apiKey.addEventListener('input', updateStatus); clearKey.addEventListener('change', updateStatus); updateStatus();
    const save = document.createElement('button'); save.type = 'submit'; save.className = 'command-button';
    save.innerHTML = '<i data-lucide="save"></i><span>保存 LLM 配置</span>';
    form.append(
      enabledLabel,
      field('Provider', provider),
      field('Base URL', baseUrl, '例如 https://api.deepseek.com；必须是 HTTP(S) 地址'),
      field('模型', model),
      field('API key', apiKey, '留空表示保留现有密钥，不会回显密钥原文'),
      clearKeyLabel,
      status,
      save,
    );
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      save.disabled = true; this.clearError();
      void updateInstitutionSettings(toggle.checked, {
        enabled: enabled.checked,
        provider: provider.value,
        base_url: baseUrl.value.trim() || null,
        model: model.value.trim() || null,
        api_key: apiKey.value.trim() || null,
        clear_api_key: clearKey.checked,
      }).then((updated) => {
        const saved = updated.llm;
        enabled.checked = saved.enabled; baseUrl.value = saved.base_url ?? ''; model.value = saved.model ?? '';
        apiKey.value = ''; clearKey.checked = false;
        apiKey.placeholder = saved.api_key_configured ? `已配置（${saved.api_key_hint ?? '密钥已隐藏'}），留空保持不变` : '输入 provider API key';
        updateEnabledState(); updateStatus();
        this.showSuccess(saved.enabled ? 'LLM 配置已保存，医生报告窗口将立即使用。' : 'LLM 已关闭，普通报告流程不受影响。');
      }).catch((error) => this.showError(errorMessage(error))).finally(() => { save.disabled = false; });
    });
    llmPanel.append(llmHeading, form);
    stack.append(panel, llmPanel);
    fragment.append(stack);
    if (generation !== this.renderGeneration) return;
    this.body.replaceChildren(fragment);
    createIcons({ icons: { Save } });
  }

  private async saveReviewRequired(toggle: HTMLInputElement, state: HTMLElement): Promise<void> {
    const previous = !toggle.checked;
    toggle.disabled = true;
    this.clearError();
    try {
      const settings = await updateInstitutionSettings(toggle.checked);
      toggle.checked = settings.review_required;
      state.textContent = settings.review_required ? '已开启' : '已关闭';
      this.showSuccess(`报告审核闭环已${settings.review_required ? '开启' : '关闭'}，新流程即时生效。`);
    } catch (error) {
      toggle.checked = previous;
      state.textContent = previous ? '已开启' : '已关闭';
      this.showError(errorMessage(error));
    } finally {
      toggle.disabled = false;
    }
  }
}

function isToolTab(tab: AdminTab): tab is ToolAdminTab {
  return tab === 'transform-tasks' || tab === 'router-monitor' || tab === 'lifecycle';
}

function templateStatusLabel(status?: string): string {
  if (status === 'draft') return '草稿';
  if (status === 'archived') return '已归档';
  return '已发布';
}

function labelled(labelText: string, control: HTMLElement): HTMLLabelElement {
  const label = document.createElement('label');
  const caption = document.createElement('span');
  caption.textContent = labelText;
  label.append(caption, control);
  return label;
}

function initialAdminTab(): AdminTab {
  const requested = localStorage.getItem('admin-console.initial-tab');
  if (requested && requested in TAB_HEADINGS) {
    localStorage.removeItem('admin-console.initial-tab');
    return requested as AdminTab;
  }
  return 'overview';
}

function checkboxLabel(labelText: string, control: HTMLInputElement): HTMLLabelElement {
  const label = labelled(labelText, control);
  label.classList.add('admin-checkbox-field');
  return label;
}

function accountInput(labelText: string, placeholder: string, type: string) {
  const label = document.createElement('label');
  label.append(document.createTextNode(labelText));
  const input = document.createElement('input');
  input.type = type;
  input.placeholder = placeholder;
  input.required = labelText !== '姓名';
  label.append(input);
  return { label, input };
}

function roleSelect(selected: string): HTMLSelectElement {
  const select = document.createElement('select');
  const roles: Array<[string, string]> = [
    ['admin', '管理员'], ['radiologist', '放射科医师'], ['technician', '技师'], ['viewer', '只读'],
  ];
  for (const [value, label] of roles) {
    const option = document.createElement('option');
    option.value = value; option.textContent = label; option.selected = value === selected; select.append(option);
  }
  return select;
}

function actionButton(label: string, action: () => void): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button'; button.className = 'command-button'; button.textContent = label;
  button.addEventListener('click', action);
  return button;
}

function errorMessage(error: unknown): string {
  if (typeof error === 'string') return error;
  if (error instanceof Error) return error.message;
  return String(error);
}

function formatDateTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', { hour12: false });
}

function dateField(labelText: string, value: string) {
  const label = document.createElement('label'); label.append(document.createTextNode(labelText));
  const input = document.createElement('input'); input.type = 'date'; input.value = value; input.required = true; label.append(input);
  return { label, input };
}

function localDate(date: Date): string {
  const offset = date.getTimezoneOffset() * 60_000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 10);
}

function exportWorkloadCsv(rows: WorkloadRow[], from: string, to: string): void {
  const header = ['姓名', '账号', '角色', '草稿', '待审核', '审核中', '已签发状态', '签发版本', '完成审核', '被审核修改', '申请单'];
  const lines = [header, ...rows.map((row) => [
    row.display_name ?? '', row.username, row.role, row.draft_reports, row.submitted_reports,
    row.under_review_reports, row.signed_status_reports, row.signed_reports,
    row.reviews_completed, row.reviewer_modifications, row.exam_requests_created,
  ])].map((columns) => columns.map((value) => `"${String(value).replace(/"/g, '""')}"`).join(','));
  const blob = new Blob([`\uFEFF${lines.join('\r\n')}`], { type: 'text/csv;charset=utf-8' });
  const link = document.createElement('a'); link.href = URL.createObjectURL(blob); link.download = `工作量-${from}-${to}.csv`; link.click();
  URL.revokeObjectURL(link.href);
}
