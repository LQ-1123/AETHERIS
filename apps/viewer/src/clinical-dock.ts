import {
  Ban,
  Edit3,
  ExternalLink,
  PanelRightClose,
  PanelRightOpen,
  createIcons,
} from 'lucide';
import {
  createExamRequestForStudy,
  examRequestForStudy,
  getStudyQc,
  listenReportWindowClosed,
  openReportWindow,
  updateReportContext,
  updateStudyQc,
  type ReportWindowContext,
} from './api';
import { formatPersonName } from './dicom-name';
import { ReportWindow } from './report-window';
import type { ExamRequest, StudyQcQueueRow } from './types';

export interface ClinicalDockOptions {
  onLayoutChange: () => void;
  onStudyBound: (studyUid: string, request: ExamRequest) => void | Promise<void>;
  onStudyQcChanged: (studyUid: string, qc: StudyQcQueueRow) => void | Promise<void>;
  onEditStudyTags: (studyUid: string) => void | Promise<void>;
}

type DockTab = 'request' | 'report';

function el<T extends HTMLElement = HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`临床停靠栏缺少节点 #${id}`);
  return node as T;
}

function errorMessage(error: unknown): string {
  if (typeof error === 'string') return error;
  if (error instanceof Error) return error.message;
  return String(error);
}

function normalizeSex(value: string | null | undefined): string {
  const normalized = (value ?? '').trim().toUpperCase();
  if (normalized === 'M' || normalized === '男') return 'M';
  if (normalized === 'F' || normalized === '女') return 'F';
  if (normalized === 'O' || normalized === '其他') return 'O';
  return '';
}

function normalizeBirthDate(value: string | null | undefined): string {
  const raw = (value ?? '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  const digits = raw.replace(/[^0-9]/g, '');
  if (digits.length === 8) {
    return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`;
  }
  return '';
}

const KNOWN_MODALITIES = new Set(['CT', 'MR', 'CR', 'DX', 'US', 'XA', 'MG']);

/** 右侧可收起但不可关闭的临床工作区（申请建档 / 诊断报告 + 独立弹窗）。 */
export class ClinicalDock {
  private readonly workspace = el<HTMLElement>('workspace');
  private readonly dock = el<HTMLElement>('clinical-dock');
  private readonly bar = el<HTMLButtonElement>('clinical-dock-bar');
  private readonly barLabel = el<HTMLElement>('dock-bar-label');
  private readonly barBadge = el<HTMLElement>('dock-bar-badge');

  private readonly tabRequest = el<HTMLButtonElement>('dock-tab-request');
  private readonly tabReport = el<HTMLButtonElement>('dock-tab-report');
  private readonly singleTitle = el<HTMLElement>('dock-single-title');
  private readonly popoutButton = el<HTMLButtonElement>('dock-popout-report');
  private readonly collapseButton = el<HTMLButtonElement>('dock-collapse-btn');

  private readonly requestPane = el<HTMLElement>('dock-request-pane');
  private readonly requestStatus = el<HTMLElement>('dock-request-status');
  private readonly requestSummary = el<HTMLElement>('dock-request-summary');
  private readonly requestForm = el<HTMLFormElement>('dock-request-form');
  private readonly reqPatientId = el<HTMLInputElement>('dock-req-patient-id');
  private readonly reqPatientName = el<HTMLInputElement>('dock-req-patient-name');
  private readonly reqBirthDate = el<HTMLInputElement>('dock-req-birth-date');
  private readonly reqSex = el<HTMLSelectElement>('dock-req-sex');
  private readonly reqModality = el<HTMLSelectElement>('dock-req-modality');
  private readonly reqBodyPart = el<HTMLInputElement>('dock-req-body-part');
  private readonly reqType = el<HTMLSelectElement>('dock-req-type');
  private readonly reqScheduledAt = el<HTMLInputElement>('dock-req-scheduled-at');
  private readonly reqIndication = el<HTMLTextAreaElement>('dock-req-indication');
  private readonly reqError = el<HTMLElement>('dock-req-error');
  private readonly reqNotice = el<HTMLElement>('dock-req-notice');
  private readonly reqSubmit = el<HTMLButtonElement>('dock-req-submit');

  private readonly qcBadge = el<HTMLElement>('dock-qc-badge');
  private readonly editTagsButton = el<HTMLButtonElement>('dock-edit-tags-btn');
  private readonly discardToggleButton = el<HTMLButtonElement>('dock-discard-toggle-btn');
  private readonly discardBox = el<HTMLFormElement>('dock-discard-box');
  private readonly discardReason = el<HTMLSelectElement>('dock-discard-reason');
  private readonly discardComment = el<HTMLTextAreaElement>('dock-discard-comment');
  private readonly discardCancelButton = el<HTMLButtonElement>('dock-discard-cancel');
  private readonly discardConfirmButton = el<HTMLButtonElement>('dock-discard-confirm');

  private readonly reportPane = el<HTMLElement>('dock-report-pane');
  private readonly reportPoppedNote = el<HTMLElement>('dock-report-popped-note');
  private readonly focusPopoutButton = el<HTMLButtonElement>('dock-focus-popout-btn');
  private readonly reportHost = el<HTMLElement>('clinical-dock-report-host');

  private readonly reportWindow: ReportWindow;

  private context: ReportWindowContext | null = null;
  private examRequest: ExamRequest | null = null;
  private qcRow: StudyQcQueueRow | null = null;
  private visible = false;
  private collapsed = false;
  private poppedOut = false;
  private activeTab: DockTab = 'report';
  private saving = false;
  private openSeq = 0;

  constructor(private readonly options: ClinicalDockOptions) {
    const reportRoot = el<HTMLElement>('report-window-root');
    reportRoot.classList.add('rw-embedded');
    reportRoot.hidden = false;
    this.reportHost.appendChild(reportRoot);
    this.reportWindow = new ReportWindow({ embedded: true });

    this.tabRequest.addEventListener('click', () => this.switchTab('request'));
    this.tabReport.addEventListener('click', () => this.switchTab('report'));
    this.collapseButton.addEventListener('click', () => this.setCollapsed(true));
    this.bar.addEventListener('click', () => this.setCollapsed(false));
    this.popoutButton.addEventListener('click', () => void this.popoutReport());
    this.focusPopoutButton.addEventListener('click', () => void this.popoutReport());
    this.requestForm.addEventListener('submit', (event) => {
      event.preventDefault();
      void this.submitRequest();
    });
    this.editTagsButton.addEventListener('click', () => {
      if (this.context?.studyUid) {
        void this.options.onEditStudyTags(this.context.studyUid);
      }
    });
    this.discardToggleButton.addEventListener('click', () => {
      void this.handleDiscardOrRestoreClick();
    });
    this.discardCancelButton.addEventListener('click', () => {
      this.discardBox.hidden = true;
    });
    this.discardBox.addEventListener('submit', (event) => {
      event.preventDefault();
      void this.confirmDiscard();
    });

    void listenReportWindowClosed(() => {
      if (!this.poppedOut) return;
      this.poppedOut = false;
      this.syncReportHost();
      if (this.visible && this.context && this.canViewReport()) {
        void this.reportWindow.setContext(this.context);
      }
    });
  }

  private role(): string {
    return (this.context?.user.role ?? '').trim();
  }

  private canManageRequest(): boolean {
    const role = this.role();
    return role === 'technician' || role === 'admin';
  }

  private canViewReport(): boolean {
    return this.role() !== 'technician';
  }

  async openStudy(context: ReportWindowContext): Promise<void> {
    const seq = ++this.openSeq;
    const sameStudy = this.visible && this.context?.studyUid === context.studyUid;
    this.context = context;
    this.visible = true;
    this.reqError.hidden = true;
    this.reqNotice.hidden = true;
    this.discardBox.hidden = true;

    const role = this.role();
    const canRequest = this.canManageRequest();
    const canReport = this.canViewReport();
    if (!sameStudy) {
      this.collapsed = role !== 'technician' && role !== 'radiologist' && role !== 'admin';
    }

    const [requestResult, qcResult] = await Promise.allSettled([
      examRequestForStudy(context.studyUid),
      canRequest ? getStudyQc(context.studyUid) : Promise.resolve(null),
    ]);
    if (seq !== this.openSeq) return;

    this.examRequest = requestResult.status === 'fulfilled' ? requestResult.value : null;
    this.qcRow = qcResult.status === 'fulfilled' ? qcResult.value : null;

    if (!sameStudy) {
      if (role === 'technician') {
        this.activeTab = 'request';
      } else if (role === 'admin') {
        this.activeTab = this.examRequest ? 'report' : 'request';
      } else {
        this.activeTab = 'report';
      }
    }

    this.renderRequestSection();
    this.renderQcSection();
    this.renderLayoutState();

    if (canReport) {
      if (this.poppedOut) {
        await updateReportContext(context).catch(() => undefined);
      } else {
        await this.reportWindow.setContext(context);
      }
    } else {
      await this.reportWindow.setContext(null);
    }
  }

  async syncContext(context: ReportWindowContext): Promise<void> {
    if (!this.visible) {
      await this.openStudy(context);
      return;
    }
    this.context = context;
    this.renderLayoutState();
    if (this.canViewReport()) {
      if (this.poppedOut) {
        await updateReportContext(context).catch(() => undefined);
      } else {
        await this.reportWindow.setContext(context);
      }
    }
  }

  hide(): void {
    this.openSeq += 1;
    this.visible = false;
    this.context = null;
    this.examRequest = null;
    this.qcRow = null;
    this.dock.hidden = true;
    this.bar.hidden = true;
    this.workspace.classList.remove('dock-open', 'dock-collapsed');
    void this.reportWindow.setContext(null);
    this.options.onLayoutChange();
  }

  private switchTab(tab: DockTab): void {
    if (tab === 'request' && !this.canManageRequest()) return;
    if (tab === 'report' && !this.canViewReport()) return;
    this.activeTab = tab;
    this.renderLayoutState();
  }

  private setCollapsed(collapsed: boolean): void {
    if (!this.visible) return;
    this.collapsed = collapsed;
    this.renderLayoutState();
    this.options.onLayoutChange();
  }

  private syncReportHost(): void {
    this.reportPoppedNote.hidden = !this.poppedOut;
    this.reportHost.hidden = this.poppedOut;
  }

  private renderLayoutState(): void {
    if (!this.visible || !this.context) {
      this.dock.hidden = true;
      this.bar.hidden = true;
      this.workspace.classList.remove('dock-open', 'dock-collapsed');
      return;
    }

    const canRequest = this.canManageRequest();
    const canReport = this.canViewReport();
    if (this.activeTab === 'request' && !canRequest) this.activeTab = 'report';
    if (this.activeTab === 'report' && !canReport) this.activeTab = 'request';

    const dualTab = canRequest && canReport;
    this.tabRequest.hidden = !dualTab;
    this.tabReport.hidden = !dualTab;
    this.singleTitle.hidden = dualTab;
    if (!dualTab) {
      this.singleTitle.textContent = this.activeTab === 'request' ? '申请建档 · 技师工作区' : '诊断报告';
    }
    this.tabRequest.classList.toggle('active', this.activeTab === 'request');
    this.tabRequest.setAttribute('aria-selected', String(this.activeTab === 'request'));
    this.tabReport.classList.toggle('active', this.activeTab === 'report');
    this.tabReport.setAttribute('aria-selected', String(this.activeTab === 'report'));

    this.popoutButton.hidden = !(canReport && this.activeTab === 'report');
    this.requestPane.hidden = !(canRequest && this.activeTab === 'request');
    this.reportPane.hidden = !(canReport && this.activeTab === 'report');
    this.syncReportHost();

    this.dock.hidden = this.collapsed;
    this.bar.hidden = !this.collapsed;
    this.workspace.classList.toggle('dock-open', !this.collapsed);
    this.workspace.classList.toggle('dock-collapsed', this.collapsed);

    this.barLabel.textContent = this.activeTab === 'request'
      ? (this.examRequest ? '建档与管理' : '申请建档')
      : '诊断报告';
    const showUnboundDot = this.qcRow?.status === 'qc_failed' || (canRequest && !this.examRequest);
    this.barBadge.hidden = !showUnboundDot;
    this.barBadge.textContent = this.qcRow?.status === 'qc_failed' ? '已弃用' : '待建档';

    createIcons({
      icons: { Ban, Edit3, ExternalLink, PanelRightClose, PanelRightOpen },
    });
  }

  private renderRequestSection(): void {
    const context = this.context;
    if (!context || !this.canManageRequest()) return;

    const bound = this.examRequest;
    if (bound) {
      this.requestStatus.textContent = '已建档';
      this.requestStatus.dataset.state = 'bound';
      this.requestForm.hidden = true;
      this.requestSummary.hidden = false;
      this.requestSummary.replaceChildren();
      const rows: Array<[string, string]> = [
        ['Patient ID', bound.patient_id],
        ['患者姓名', formatPersonName(bound.patient_name) || '--'],
        ['性别 / 出生日期', `${bound.patient_sex || '--'} · ${bound.patient_birth_date || '--'}`],
        ['检查项目', `${bound.modality} · ${bound.body_part} · ${bound.request_type}`],
        ['临床指征', bound.clinical_indication],
        ['申请建档人', bound.requested_by_name || '--'],
      ];
      for (const [label, value] of rows) {
        const line = document.createElement('div');
        line.className = 'dock-summary-row';
        const key = document.createElement('span');
        key.textContent = label;
        const val = document.createElement('strong');
        val.textContent = value;
        line.append(key, val);
        this.requestSummary.append(line);
      }
      return;
    }

    this.requestStatus.textContent = '待建档';
    this.requestStatus.dataset.state = 'unbound';
    this.requestSummary.hidden = true;
    this.requestForm.hidden = false;
    this.reqPatientId.value = context.patientId ?? '';
    const rawName = formatPersonName(context.patientName);
    this.reqPatientName.value = rawName === context.patientId || rawName === '未提供' ? '' : rawName;
    this.reqBirthDate.value = normalizeBirthDate(context.patientBirthDate);
    this.reqSex.value = normalizeSex(context.patientSex);
    const mod = (context.modality ?? 'CT').trim().toUpperCase();
    this.reqModality.value = KNOWN_MODALITIES.has(mod) ? mod : 'CT';
    if (!this.reqBodyPart.value.trim()) this.reqBodyPart.value = '';
    if (!this.reqType.value) this.reqType.value = '平扫';
    this.reqScheduledAt.value = '';
  }

  private renderQcSection(): void {
    if (!this.canManageRequest()) return;
    const qc = this.qcRow;
    const discarded = qc?.status === 'qc_failed';
    this.qcBadge.dataset.status = qc?.status ?? 'qc_passed';
    this.qcBadge.textContent = discarded
      ? `已弃用${qc?.error_type ? ` · ${qc.error_type}` : ''}`
      : '正常可用';
    this.discardToggleButton.disabled = this.saving || !qc;
    this.discardToggleButton.classList.toggle('danger-outline', !discarded);
    this.discardToggleButton.classList.toggle('restore-outline', discarded);
    this.discardToggleButton.innerHTML = discarded
      ? '<i data-lucide="panel-right-open"></i><span>恢复为可用影像</span>'
      : '<i data-lucide="ban"></i><span>弃用影像</span>';
    createIcons({ icons: { Ban, PanelRightOpen } });
  }

  private async submitRequest(): Promise<void> {
    if (!this.context || this.saving) return;
    this.saving = true;
    this.reqError.hidden = true;
    this.reqNotice.hidden = true;
    this.reqSubmit.disabled = true;
    try {
      const scheduledValue = this.reqScheduledAt.value
        ? new Date(this.reqScheduledAt.value).toISOString()
        : null;
      const created = await createExamRequestForStudy(this.context.studyUid, {
        modality: this.reqModality.value,
        bodyPart: this.reqBodyPart.value.trim(),
        requestType: this.reqType.value,
        clinicalIndication: this.reqIndication.value.trim(),
        scheduledAt: scheduledValue,
        patientId: this.reqPatientId.value.trim(),
        patientName: this.reqPatientName.value.trim(),
        patientSex: this.reqSex.value || null,
        patientBirthDate: this.reqBirthDate.value || null,
      });
      this.examRequest = created;
      this.reqNotice.textContent = '已保存申请单并绑定患者信息';
      this.reqNotice.hidden = false;
      this.renderRequestSection();
      this.renderLayoutState();
      await this.options.onStudyBound(this.context.studyUid, created);
    } catch (error) {
      this.reqError.textContent = errorMessage(error);
      this.reqError.hidden = false;
    } finally {
      this.saving = false;
      this.reqSubmit.disabled = false;
    }
  }

  private async handleDiscardOrRestoreClick(): Promise<void> {
    if (!this.context || !this.qcRow || this.saving) return;
    if (this.qcRow.status !== 'qc_failed') {
      this.discardBox.hidden = !this.discardBox.hidden;
      if (!this.discardBox.hidden) this.discardComment.focus();
      return;
    }
    this.saving = true;
    this.reqError.hidden = true;
    this.discardToggleButton.disabled = true;
    try {
      const updated = await updateStudyQc(
        this.context.studyUid,
        this.qcRow.revision,
        'qc_passed',
        null,
        '技师复核后恢复使用',
      );
      this.qcRow = updated;
      this.reqNotice.textContent = '已恢复为正常影像，医生队列可见';
      this.reqNotice.hidden = false;
      this.renderQcSection();
      this.renderLayoutState();
      await this.options.onStudyQcChanged(this.context.studyUid, updated);
    } catch (error) {
      this.reqError.textContent = errorMessage(error);
      this.reqError.hidden = false;
    } finally {
      this.saving = false;
      this.discardToggleButton.disabled = false;
    }
  }

  private async confirmDiscard(): Promise<void> {
    if (!this.context || !this.qcRow || this.saving) return;
    const comment = this.discardComment.value.trim();
    if (!comment) {
      this.reqError.textContent = '请填写弃用备注说明';
      this.reqError.hidden = false;
      this.discardComment.focus();
      return;
    }
    this.saving = true;
    this.reqError.hidden = true;
    this.discardConfirmButton.disabled = true;
    try {
      const updated = await updateStudyQc(
        this.context.studyUid,
        this.qcRow.revision,
        'qc_failed',
        this.discardReason.value,
        comment,
      );
      this.qcRow = updated;
      this.discardBox.hidden = true;
      this.discardComment.value = '';
      this.reqNotice.textContent = '已弃用该影像，常规医生队列将不再展示';
      this.reqNotice.hidden = false;
      this.renderQcSection();
      this.renderLayoutState();
      await this.options.onStudyQcChanged(this.context.studyUid, updated);
    } catch (error) {
      this.reqError.textContent = errorMessage(error);
      this.reqError.hidden = false;
    } finally {
      this.saving = false;
      this.discardConfirmButton.disabled = false;
    }
  }

  private async popoutReport(): Promise<void> {
    if (!this.context || !this.canViewReport()) return;
    try {
      await openReportWindow(this.context);
      this.poppedOut = true;
      this.syncReportHost();
    } catch (error) {
      this.reqError.textContent = errorMessage(error);
      this.reqError.hidden = false;
    }
  }
}
