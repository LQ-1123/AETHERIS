import { listStudyQc, updateStudyQc } from './api';
import type { StudyQcQueueRow, StudyQcStatus } from './types';

function required<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`缺少元素 #${id}`);
  return element as T;
}

const LABELS: Record<StudyQcStatus, string> = {
  received: '待建档',
  qc_pending: '待质控',
  qc_passed: '已通过',
  qc_failed: '质控失败',
  waiting_resend: '待补传',
  needs_manual_review: '人工复核',
};

const DATE_TIME_FORMATTER = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});

/** 独立质控工作台：队列只负责选择，详情区承载判断和处理。 */
export class QcWindow {
  private rows: StudyQcQueueRow[] = [];
  private busy = false;
  private selectedStudyUid: string | null = null;
  private pendingAction: { row: StudyQcQueueRow; next: StudyQcStatus } | null = null;

  private readonly root = required<HTMLElement>('qc-window-root');
  private readonly queue = required<HTMLElement>('qc-queue');
  private readonly queueEmpty = required<HTMLElement>('qc-queue-empty');
  private readonly queueCount = required<HTMLElement>('qc-queue-count');
  private readonly status = required<HTMLElement>('qc-status');
  private readonly filter = required<HTMLSelectElement>('qc-filter');
  private readonly detailEmpty = required<HTMLElement>('qc-detail-empty');
  private readonly detailContent = required<HTMLElement>('qc-detail-content');
  private readonly detailPatient = required<HTMLElement>('qc-detail-patient');
  private readonly detailMeta = required<HTMLElement>('qc-detail-meta');
  private readonly detailStatus = required<HTMLElement>('qc-detail-status');
  private readonly detailStudy = required<HTMLElement>('qc-detail-study');
  private readonly detailSource = required<HTMLElement>('qc-detail-source');
  private readonly issueSection = required<HTMLElement>('qc-detail-issue-section');
  private readonly detailIssue = required<HTMLElement>('qc-detail-issue');
  private readonly actionHint = required<HTMLElement>('qc-action-hint');
  private readonly actionButtons = required<HTMLElement>('qc-action-buttons');
  private readonly actionForm = required<HTMLFormElement>('qc-action-form');
  private readonly errorTypeField = required<HTMLElement>('qc-error-type-field');
  private readonly errorType = required<HTMLInputElement>('qc-error-type');
  private readonly comment = required<HTMLTextAreaElement>('qc-comment');
  private readonly commentLabel = required<HTMLElement>('qc-comment-label');

  constructor() {
    required<HTMLButtonElement>('qc-refresh').addEventListener('click', () => void this.refresh());
    required<HTMLButtonElement>('qc-close').addEventListener('click', () => window.close());
    this.filter.addEventListener('change', () => void this.refresh());
    this.queue.addEventListener('click', (event) => {
      const target = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-study-uid]');
      if (target?.dataset.studyUid) this.select(target.dataset.studyUid);
    });
    required<HTMLButtonElement>('qc-action-cancel').addEventListener('click', () => this.cancelAction());
    this.actionForm.addEventListener('submit', (event) => {
      event.preventDefault();
      void this.submitAction();
    });
  }

  async init(): Promise<void> {
    this.root.hidden = false;
    await this.refresh();
  }

  private async refresh(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.status.textContent = '加载中…';
    try {
      this.rows = await listStudyQc(this.filter.value || null);
      if (!this.rows.some((row) => row.study_uid === this.selectedStudyUid)) {
        this.selectedStudyUid = this.rows[0]?.study_uid ?? null;
      }
      this.pendingAction = null;
      this.render();
      this.status.textContent = `${this.rows.length} 项`;
    } catch (error) {
      this.status.textContent = `加载失败：${error instanceof Error ? error.message : String(error)}`;
    } finally {
      this.busy = false;
    }
  }

  private render(): void {
    this.renderQueue();
    this.renderDetail();
  }

  private renderQueue(): void {
    this.queue.replaceChildren();
    this.queueCount.textContent = String(this.rows.length);
    this.queueEmpty.hidden = this.rows.length > 0;
    for (const row of this.rows) {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'qc-queue-item';
      item.dataset.studyUid = row.study_uid;
      item.setAttribute('role', 'option');
      item.setAttribute('aria-selected', String(row.study_uid === this.selectedStudyUid));
      if (row.study_uid === this.selectedStudyUid) item.classList.add('is-selected');

      const heading = document.createElement('span');
      heading.className = 'qc-queue-item-heading';
      heading.textContent = row.patient_name?.trim() || '未命名患者';
      const patientId = document.createElement('small');
      patientId.textContent = row.patient_id;
      heading.append(patientId);

      const meta = document.createElement('span');
      meta.className = 'qc-queue-item-meta';
      meta.textContent = [row.modalities.join('/') || '未知模态', formatDate(row.study_date)].join(' · ');

      const state = document.createElement('span');
      state.className = 'qc-state-badge qc-state-badge-compact';
      state.dataset.status = row.status;
      state.textContent = LABELS[row.status];

      item.append(heading, meta, state);
      this.queue.append(item);
    }
  }

  private renderDetail(): void {
    const row = this.rows.find((candidate) => candidate.study_uid === this.selectedStudyUid) ?? null;
    this.detailEmpty.hidden = Boolean(row);
    this.detailContent.hidden = !row;
    if (!row) return;

    this.detailPatient.textContent = row.patient_name?.trim() || '未命名患者';
    this.detailMeta.textContent = [
      row.patient_id,
      row.modalities.join('/') || '未知模态',
      formatDate(row.study_date),
    ].filter(Boolean).join(' · ');
    this.detailStatus.dataset.status = row.status;
    this.detailStatus.textContent = LABELS[row.status];

    this.setDefinitionList(this.detailStudy, [
      ['检查日期', formatDate(row.study_date)],
      ['检查号', row.accession_number || '--'],
      ['序列 / 图像', `${row.series_count} / ${row.instance_count}`],
      ['Study UID', row.study_uid, 'qc-mono-value'],
    ]);
    this.setDefinitionList(this.detailSource, [
      ['来源', row.source_devices.length ? row.source_devices.join(', ') : '自动归属'],
      ['来源状态', row.source_statuses.length ? row.source_statuses.join(', ') : '--'],
      ['首次接收', formatDateTime(row.first_received_at)],
      ['最近接收', formatDateTime(row.last_received_at)],
      ['检查申请', row.has_exam_request ? '已关联' : '未关联'],
    ]);

    const hasIssue = Boolean(row.error_type || row.comment || row.checked_by_name);
    this.issueSection.hidden = !hasIssue;
    if (hasIssue) {
      this.setDefinitionList(this.detailIssue, [
        ['异常类型', row.error_type || '--'],
        ['备注', row.comment || '--'],
        ['处理人', row.checked_by_name || '--'],
        ['处理时间', formatDateTime(row.checked_at)],
      ]);
    }
    this.renderActions(row);
  }

  private setDefinitionList(target: HTMLElement, values: Array<[string, string, string?]>): void {
    target.replaceChildren();
    for (const [label, value, className] of values) {
      const term = document.createElement('dt');
      term.textContent = label;
      const description = document.createElement('dd');
      description.textContent = value;
      if (className) description.className = className;
      target.append(term, description);
    }
  }

  private select(studyUid: string): void {
    if (this.busy || studyUid === this.selectedStudyUid) return;
    this.selectedStudyUid = studyUid;
    this.pendingAction = null;
    this.render();
  }

  private renderActions(row: StudyQcQueueRow): void {
    this.actionButtons.replaceChildren();
    this.actionForm.hidden = true;
    if (this.pendingAction?.row.study_uid !== row.study_uid) this.pendingAction = null;
    const actions = this.actionsFor(row.status);
    this.actionHint.textContent = actions.length ? '确认影像来源和完整性后选择结果' : '该检查已完成质控';
    for (const [label, next] of actions) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'command-button';
      if (next === 'qc_failed' || next === 'needs_manual_review') button.classList.add('danger');
      button.textContent = label;
      button.addEventListener('click', () => this.beginAction(row, next));
      this.actionButtons.append(button);
    }
  }

  private actionsFor(status: StudyQcStatus): Array<[string, StudyQcStatus]> {
    if (status === 'received') return [['开始质控', 'qc_pending']];
    if (status === 'qc_pending') return [['通过', 'qc_passed'], ['失败', 'qc_failed'], ['转人工', 'needs_manual_review']];
    if (status === 'qc_failed') return [['要求补传', 'waiting_resend'], ['转人工', 'needs_manual_review']];
    if (status === 'waiting_resend') return [['收到补传', 'qc_pending'], ['转人工', 'needs_manual_review']];
    if (status === 'needs_manual_review') return [['重新质控', 'qc_pending'], ['通过', 'qc_passed'], ['失败', 'qc_failed']];
    if (status === 'qc_passed') return [['重新质控', 'qc_pending']];
    return [];
  }

  private beginAction(row: StudyQcQueueRow, next: StudyQcStatus): void {
    if (this.busy) return;
    this.pendingAction = { row, next };
    const needsReason = next === 'qc_failed' || next === 'waiting_resend' || next === 'needs_manual_review'
      || (next === 'qc_pending' && row.status === 'qc_passed');
    if (!needsReason) {
      void this.executeAction(row, next, null, null);
      return;
    }
    this.actionForm.hidden = false;
    const needsErrorType = next !== 'qc_pending' || row.status !== 'qc_passed';
    this.errorTypeField.hidden = !needsErrorType;
    this.errorType.required = needsErrorType;
    this.errorType.value = row.error_type ?? '';
    this.commentLabel.textContent = next === 'qc_pending' ? '重新质控原因' : '处理备注';
    this.comment.value = row.comment ?? '';
    this.comment.required = true;
    (needsErrorType ? this.errorType : this.comment).focus();
  }

  private cancelAction(): void {
    this.pendingAction = null;
    this.actionForm.hidden = true;
    const row = this.rows.find((candidate) => candidate.study_uid === this.selectedStudyUid);
    if (row) this.renderActions(row);
  }

  private async submitAction(): Promise<void> {
    const pending = this.pendingAction;
    if (!pending) return;
    const errorType = this.errorTypeField.hidden ? null : this.errorType.value.trim() || null;
    const comment = this.comment.value.trim() || null;
    if ((!this.errorTypeField.hidden && !errorType) || !comment) {
      this.status.textContent = this.errorTypeField.hidden ? '请填写重新质控原因' : '请填写异常类型和处理备注';
      return;
    }
    await this.executeAction(pending.row, pending.next, errorType, comment);
  }

  private async executeAction(
    row: StudyQcQueueRow,
    next: StudyQcStatus,
    errorType: string | null,
    comment: string | null,
  ): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.status.textContent = '正在保存…';
    this.setControlsDisabled(true);
    try {
      await updateStudyQc(row.study_uid, row.revision, next, errorType, comment);
      this.busy = false;
      await this.refresh();
    } catch (error) {
      this.busy = false;
      this.status.textContent = `操作失败：${error instanceof Error ? error.message : String(error)}`;
      this.setControlsDisabled(false);
    }
  }

  private setControlsDisabled(disabled: boolean): void {
    this.actionButtons.querySelectorAll<HTMLButtonElement>('button').forEach((button) => { button.disabled = disabled; });
    this.actionForm.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLButtonElement>('input, textarea, button').forEach((control) => { control.disabled = disabled; });
  }
}

function formatDate(value: string | null): string {
  if (!value) return '--';
  const digits = value.replace(/\D/g, '');
  if (digits.length === 8) return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`;
  return value;
}

function formatDateTime(value: string | null): string {
  if (!value) return '--';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : DATE_TIME_FORMATTER.format(date);
}
