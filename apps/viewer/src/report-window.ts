import {
  beginReportAmendment,
  createReport,
  getReportContext,
  listenReportContext,
  listReportTemplates,
  listReports,
  listReportVersions,
  listReviewQueue,
  listStudySeries,
  reviewReport,
  signReport,
  startReportReview,
  submitReport,
  updateReportDraft,
  type ReportWindowContext,
} from './api';
import { htmlToText, plainToHtml, sanitizeReportHtml } from './rich-text';
import type { DiagnosticReport, ReportTemplate, ReportVersion, ReviewQueueEntry } from './types';

function el<T extends HTMLElement = HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) throw new Error(`缺少元素 #${id}`);
  return found as T;
}

const STATUS_LABEL: Record<string, { text: string; status: string }> = {
  pending: { text: '待书写', status: 'pending' },
  writing: { text: '书写中', status: 'writing' },
  locked: { text: '已锁定', status: 'locked' },
  submitted: { text: '待审核', status: 'submitted' },
  under_review: { text: '审核中', status: 'under_review' },
  signed: { text: '已签发', status: 'signed' },
};

/** 报告独立小窗：紧凑单栏，双屏工作流下拖到第二块屏边看边写。 */
export class ReportWindow {
  private context: ReportWindowContext | null = null;
  private report: DiagnosticReport | null = null;
  private versions: ReportVersion[] = [];
  private templates: ReportTemplate[] = [];
  private busy = false;
  private lastEditor: 'findings' | 'impression' | null = null;

  private readonly findings = el<HTMLDivElement>('rw-findings');
  private readonly impression = el<HTMLDivElement>('rw-impression');
  private readonly positive = el<HTMLInputElement>('rw-positive');
  private readonly drawer = el<HTMLElement>('rw-drawer');

  // ---- 审核条（动态创建：index.html 不在本任务改动域内）----
  private readonly reviewBar: HTMLElement;
  private readonly reviewHint: HTMLElement;
  private readonly reviewComment: HTMLTextAreaElement;
  private readonly reviewSubmitBtn: HTMLButtonElement;
  private readonly reviewStartBtn: HTMLButtonElement;
  private readonly reviewApproveBtn: HTMLButtonElement;
  private readonly reviewRejectBtn: HTMLButtonElement;

  constructor() {
    el<HTMLButtonElement>('rw-image').addEventListener('click', async () => {
      // 聚焦主窗（切回影像）
      const { WebviewWindow } = await import('@tauri-apps/api/webviewWindow');
      const main = await WebviewWindow.getByLabel('main');
      await main?.setFocus();
    });
    el<HTMLButtonElement>('rw-save').addEventListener('click', () => void this.save());
    el<HTMLButtonElement>('rw-sign').addEventListener('click', () => void this.sign());
    el<HTMLButtonElement>('rw-amend').addEventListener('click', () => void this.amend());
    el<HTMLButtonElement>('rw-create').addEventListener('click', () => void this.create());
    el<HTMLButtonElement>('rw-template-btn').addEventListener('click', () => this.openTemplates());
    el<HTMLButtonElement>('rw-versions-btn').addEventListener('click', () => this.openVersions());
    el<HTMLButtonElement>('rw-drawer-close').addEventListener('click', () => { this.drawer.hidden = true; });
    this.positive.addEventListener('change', () => el<HTMLButtonElement>('rw-save').disabled = false);

    this.reviewBar = this.buildReviewBar();
    this.reviewHint = this.reviewBar.querySelector<HTMLElement>('.rw-review-hint')!;
    this.reviewComment = this.reviewBar.querySelector<HTMLTextAreaElement>('.rw-review-comment')!;
    this.reviewSubmitBtn = this.reviewBar.querySelector<HTMLButtonElement>('#rw-submit')!;
    this.reviewStartBtn = this.reviewBar.querySelector<HTMLButtonElement>('#rw-review-start')!;
    this.reviewApproveBtn = this.reviewBar.querySelector<HTMLButtonElement>('#rw-review-approve')!;
    this.reviewRejectBtn = this.reviewBar.querySelector<HTMLButtonElement>('#rw-review-reject')!;

    for (const editor of [this.findings, this.impression]) {
      editor.addEventListener('focus', () => {
        this.lastEditor = editor.dataset.editor as 'findings' | 'impression';
      });
      editor.addEventListener('input', () => { el<HTMLButtonElement>('rw-save').disabled = false; });
    }
    for (const button of document.querySelectorAll<HTMLButtonElement>('[data-rich]')) {
      button.addEventListener('click', () => {
        document.execCommand(button.dataset.rich as string, false);
        el<HTMLButtonElement>('rw-save').disabled = false;
        this.lastEditor ??= 'findings';
      });
    }
    document.addEventListener('keydown', (event) => this.onKeydown(event));
  }

  /** 审核条 UI：提交审核（作者）/ 开始审核 · 通过 · 退回 + 意见输入（审核人）。 */
  private buildReviewBar(): HTMLElement {
    const bar = document.createElement('div');
    bar.className = 'rw-review-bar';
    bar.hidden = true;
    bar.style.cssText = 'display:flex;flex-direction:column;gap:6px;padding:8px 10px;border-top:1px solid #2a3a44;';

    const hint = document.createElement('div');
    hint.className = 'rw-review-hint';
    hint.style.cssText = 'font-size:11px;color:#c6d4d9;';

    const comment = document.createElement('textarea');
    comment.className = 'rw-review-comment';
    comment.rows = 2;
    comment.placeholder = '审核意见（退回时必填）';
    comment.style.cssText = 'width:100%;box-sizing:border-box;background:#101c22;color:#dce8ec;border:1px solid #2a3a44;border-radius:6px;padding:6px;font-size:12px;resize:vertical;';

    const actions = document.createElement('div');
    actions.className = 'rw-review-actions';
    actions.style.cssText = 'display:flex;gap:6px;flex-wrap:wrap;';

    const submit = this.reviewButton('rw-submit', '提交审核', () => void this.submitForReview());
    const start = this.reviewButton('rw-review-start', '开始审核', () => void this.startReview());
    const approve = this.reviewButton('rw-review-approve', '审核通过', () => void this.doReview('approve'));
    const reject = this.reviewButton('rw-review-reject', '退回修改', () => void this.doReview('reject'));
    const queue = this.reviewButton('rw-review-queue-btn', '待审队列', () => void this.openReviewQueue());
    queue.hidden = false;
    actions.append(submit, start, approve, reject, queue);
    bar.append(hint, comment, actions);

    const footer = document.querySelector<HTMLElement>('#report-window-root .rw-actions');
    (footer ?? this.drawer.parentElement)?.after(bar);
    return bar;
  }

  private reviewButton(id: string, label: string, onClick: () => void): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.id = id;
    button.className = 'command-button';
    button.textContent = label;
    button.hidden = true;
    button.addEventListener('click', onClick);
    return button;
  }

  async init(): Promise<void> {
    try {
      await listenReportContext((context) => void this.applyContext(context));
      const context = await getReportContext();
      if (context) await this.applyContext(context);
    } catch (error) {
      console.error('报告窗初始化失败', error);
      this.showError(`初始化失败：${errorMessage(error)}`);
    }
  }

  private async applyContext(context: ReportWindowContext): Promise<void> {
    this.context = context;
    el('rw-title').textContent = `诊断报告 · ${context.patientName}`;
    el('rw-patient-strip').textContent = [
      context.patientName,
      context.patientId,
      context.patientSex,
      context.patientBirthDate ? `${ageFromBirthDate(context.patientBirthDate)}` : null,
      context.modality,
      context.seriesDescription,
      context.studyDate,
    ].filter(Boolean).join(' · ');
    await this.refresh();
  }

  private onKeydown(event: KeyboardEvent): void {
    const target = event.target as HTMLElement | null;
    if (!target?.closest('.report-editor')) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      void this.save();
    } else if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      void this.sign();
    }
  }

  private writable(): boolean {
    return this.context?.user.role === 'radiologist';
  }

  async refresh(): Promise<void> {
    if (!this.context) return;
    if (this.busy) return;
    this.busy = true;
    try {
      const { studyUid, modality } = this.context;
      const [reports, templates] = await Promise.all([
        listReports(studyUid),
        listReportTemplates(modality ?? undefined),
      ]);
      this.templates = templates;
      this.report = reports[0] ?? null;
      this.versions = [];
      if (this.report?.status === 'signed') {
        this.versions = await listReportVersions(this.report.id);
      }
      this.render();
    } catch (error) {
      this.showError(errorMessage(error));
    } finally {
      this.busy = false;
    }
  }

  private showError(message: string): void {
    el('rw-workitem-text').textContent = message;
    el('rw-workitem').hidden = false;
  }

  private render(): void {
    this.renderStatus();
    const report = this.report;
    if (!report) {
      this.renderEmpty();
      return;
    }
    this.renderDocument(report);
    this.renderSignature(report);
    this.renderReview(report);
  }

  private renderStatus(): void {
    const report = this.report;
    let key = 'pending';
    if (report) {
      if (report.status === 'signed') key = 'signed';
      else if (report.status === 'submitted') key = 'submitted';
      else if (report.status === 'under_review') key = 'under_review';
      else if (report.author_id === this.context?.user.id) key = 'writing';
      else key = 'locked';
    }
    const mapping = STATUS_LABEL[key];
    const badge = el('rw-status');
    badge.textContent = mapping.text;
    badge.dataset.status = mapping.status;
    // 新状态（待审核/审核中）没有 CSS 类，内联配色（沿用徽标体系色系）
    badge.style.background = mapping.status === 'submitted'
      ? '#3a2f14' : mapping.status === 'under_review' ? '#38294d' : '';
    badge.style.color = mapping.status === 'submitted'
      ? '#ffd98a' : mapping.status === 'under_review' ? '#d4b3ff' : '';
    // 新建按钮：待书写且可写时显示
    const showCreate = key === 'pending' && this.writable();
    el<HTMLButtonElement>('rw-create').hidden = !showCreate;
    const workItemRow = el('rw-workitem');
    if (showCreate) {
      workItemRow.hidden = false;
      el('rw-workitem-text').textContent = '待书写';
    } else {
      workItemRow.hidden = true;
    }
  }

  /** 审核条渲染：作者视图（提交审核/退回意见）与审核人视图（开始/通过/退回）。 */
  private renderReview(report: DiagnosticReport): void {
    const user = this.context?.user;
    const isAuthor = user?.id != null && report.author_id === user.id;
    const editableByAuthor =
      (report.status === 'draft' || report.status === 'amending') && isAuthor;

    // 作者：draft/amending 可提交审核；被退回时展示意见
    this.reviewSubmitBtn.hidden = !editableByAuthor;
    this.reviewStartBtn.hidden = true;
    this.reviewApproveBtn.hidden = true;
    this.reviewRejectBtn.hidden = true;
    this.reviewComment.hidden = true;
    this.reviewComment.value = '';

    if (report.status === 'submitted' || report.status === 'under_review') {
      // 审核人视图：作者=本人时动作禁用（前端提示；后端 403 硬校验双保险）
      const reviewerActions = !isAuthor;
      this.reviewStartBtn.hidden = !(reviewerActions && report.status === 'submitted');
      this.reviewApproveBtn.hidden = !(reviewerActions && report.status === 'under_review');
      this.reviewRejectBtn.hidden = !(reviewerActions && report.status === 'under_review');
      this.reviewComment.hidden = !(reviewerActions && report.status === 'under_review');
      if (isAuthor) {
        this.reviewHint.textContent = report.status === 'submitted'
          ? '已提交审核，等待审核结果。'
          : '审核中，请等待审核结果。';
      } else if (report.status === 'submitted') {
        this.reviewHint.textContent = '该报告已提交审核，可开始审核。';
      } else {
        this.reviewHint.textContent = '审核中，请给出审核意见后通过或退回。';
      }
    } else if (editableByAuthor && report.review_comment) {
      // 被退回：展示最近一次退回意见 + 修订后重新提交
      this.reviewHint.textContent = `被退回：${report.review_comment}`;
    } else {
      this.reviewHint.textContent = '';
    }
    // 待审队列按钮常显（有报告时）；条整体仅在确实有内容时显示
    this.reviewBar.hidden = this.reviewSubmitBtn.hidden
      && this.reviewStartBtn.hidden
      && this.reviewApproveBtn.hidden
      && this.reviewRejectBtn.hidden
      && !this.reviewHint.textContent;
  }

  /** 待审队列：列出 submitted/under_review 报告（审核人视图的入口概览）。 */
  private async openReviewQueue(): Promise<void> {
    const body = el('rw-drawer-body');
    el('rw-drawer-title').textContent = '待审队列';
    body.replaceChildren();
    let entries: ReviewQueueEntry[] = [];
    try {
      entries = await listReviewQueue();
    } catch (error) {
      const message = errorMessage(error);
      this.showError(message);
      const empty = document.createElement('div');
      empty.className = 'report-template-empty';
      empty.textContent = `加载失败：${message}`;
      body.append(empty);
      this.drawer.hidden = false;
      return;
    }
    if (entries.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'report-template-empty';
      empty.textContent = '当前没有待审核的报告。';
      body.append(empty);
    } else {
      for (const entry of entries) {
        const item = document.createElement('div');
        item.className = 'report-version-title';
        const who = entry.author_name ?? `#${entry.author_id}`;
        const state = entry.status === 'under_review' ? '审核中' : '待审核';
        item.textContent = `${entry.patient_name ?? entry.patient_id} · ${entry.study_uid} · 作者 ${who} · ${state}`;
        body.append(item);
        if (entry.review_comment) {
          const note = document.createElement('div');
          note.className = 'report-template-empty';
          note.textContent = `退回意见：${entry.review_comment}`;
          body.append(note);
        }
      }
      const hint = document.createElement('div');
      hint.className = 'report-template-empty';
      hint.textContent = '在主窗口选择对应检查即可打开报告进行审核。';
      body.append(hint);
    }
    this.drawer.hidden = false;
  }

  // ---- 审核动作 ----

  private async submitForReview(): Promise<void> {
    const report = this.report;
    if (!report || (report.status !== 'draft' && report.status !== 'amending')) return;
    if (!window.confirm('提交审核？提交后不可再编辑，等待审核结果；被退回后可修订后重新提交。')) return;
    try {
      await submitReport(report.id, report.revision);
      await this.refresh();
    } catch (error) {
      this.showError(errorMessage(error));
      await this.refresh();
    }
  }

  private async startReview(): Promise<void> {
    const report = this.report;
    if (!report || report.status !== 'submitted') return;
    try {
      await startReportReview(report.id);
      await this.refresh();
    } catch (error) {
      this.showError(errorMessage(error));
      await this.refresh();
    }
  }

  private async doReview(action: 'approve' | 'reject'): Promise<void> {
    const report = this.report;
    if (!report || report.status !== 'under_review') return;
    const comment = this.reviewComment.value.trim() || null;
    if (action === 'reject' && !comment) {
      this.showError('退回必须填写审核意见');
      return;
    }
    const confirmed = action === 'approve'
      ? window.confirm('确认审核通过？通过后报告将签发，不可直接修改。')
      : window.confirm('确认退回修改？作者将收到你的意见并修订后重新提交。');
    if (!confirmed) return;
    try {
      await reviewReport(report.id, action, comment);
      this.reviewComment.value = '';
      await this.refresh();
    } catch (error) {
      this.showError(errorMessage(error));
      await this.refresh();
    }
  }

  private renderEmpty(): void {
    this.findings.contentEditable = 'false';
    this.impression.contentEditable = 'false';
    this.findings.textContent = '';
    this.impression.textContent = '';
    this.positive.disabled = true;
    this.positive.checked = false;
    el('rw-author').textContent = '--';
    el('rw-reviewer').textContent = '--';
    el<HTMLButtonElement>('rw-save').hidden = true;
    el<HTMLButtonElement>('rw-sign').hidden = true;
    el<HTMLButtonElement>('rw-amend').hidden = true;
    // 无报告时隐藏审核条（待审队列按钮仍可通过工作台进入）
    this.reviewBar.hidden = true;
  }

  private renderDocument(report: DiagnosticReport): void {
    // 草稿即锁：只有作者本人能编辑 draft/amending。
    const editable = (report.status === 'draft' || report.status === 'amending')
      && report.author_id === this.context?.user.id;
    this.findings.innerHTML = sanitizeReportHtml(contentForEditor(report.findings, report.template_payload != null));
    this.impression.innerHTML = sanitizeReportHtml(contentForEditor(report.impression, report.template_payload != null));
    this.findings.contentEditable = editable ? 'true' : 'false';
    this.impression.contentEditable = editable ? 'true' : 'false';
    this.positive.disabled = !editable;
    this.positive.checked = report.is_positive;
    el<HTMLButtonElement>('rw-save').hidden = !editable;
    el<HTMLButtonElement>('rw-sign').hidden = !editable;
    el<HTMLButtonElement>('rw-amend').hidden = report.status !== 'signed';
    el<HTMLButtonElement>('rw-save').disabled = true;
  }

  private renderSignature(report: DiagnosticReport): void {
    const user = this.context?.user;
    const author = user?.displayName || user?.username || '--';
    el('rw-author').textContent = author;
    if (report.status === 'signed' && this.versions.length > 0) {
      el('rw-reviewer').textContent = author;
    } else {
      el('rw-reviewer').textContent = '--';
    }
  }

  private openTemplates(): void {
    const body = el('rw-drawer-body');
    el('rw-drawer-title').textContent = '报告模板';
    body.replaceChildren();
    if (this.templates.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'report-template-empty';
      empty.textContent = '当前模态没有可用模板';
      body.append(empty);
    } else {
      const byBody = new Map<string, ReportTemplate[]>();
      for (const template of this.templates) {
        const key = template.body_part ?? '其他';
        (byBody.get(key) ?? byBody.set(key, []).get(key)!).push(template);
      }
      for (const [group, list] of byBody) {
        const heading = document.createElement('div');
        heading.className = 'report-template-group';
        heading.textContent = group;
        body.append(heading);
        for (const template of list) {
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'report-template-item';
          button.textContent = template.name;
          button.addEventListener('click', () => {
            this.insertTemplate(template);
            this.drawer.hidden = true;
          });
          body.append(button);
        }
      }
    }
    this.drawer.hidden = false;
  }

  private openVersions(): void {
    const body = el('rw-drawer-body');
    el('rw-drawer-title').textContent = '修改记录';
    body.replaceChildren();
    if (this.versions.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'report-template-empty';
      empty.textContent = '暂无版本';
      body.append(empty);
    } else {
      for (const version of this.versions) {
        const item = document.createElement('div');
        item.className = 'report-version-title';
        item.textContent = `v${version.version_number} · ${new Date(version.signed_at).toLocaleString()}${version.is_positive ? ' · 阳性' : ''}`;
        body.append(item);
      }
    }
    this.drawer.hidden = false;
  }

  private insertTemplate(template: ReportTemplate): void {
    const editor = this.lastEditor === 'impression' ? this.impression : this.findings;
    if (editor.contentEditable !== 'true') {
      this.showError('当前报告不可编辑，需先新建或修订');
      return;
    }
    const lines: string[] = [];
    for (const section of template.structure.sections) {
      lines.push(`【${section.title}】`);
      for (const field of section.fields) lines.push(`- ${field.label}：`);
      lines.push('');
    }
    document.execCommand('insertText', false, lines.join('\n'));
    el<HTMLButtonElement>('rw-save').disabled = false;
  }

  private async create(): Promise<void> {
    if (!this.context) return;
    try {
      // 报告按检查一份：覆盖医生有访问权的全部序列（list_study_series 已按授权过滤）
      const series = await listStudySeries(this.context.studyUid);
      const seriesUids = series.map((entry) => entry.series_uid);
      const report = await createReport(this.context.studyUid, seriesUids, null, false);
      this.report = report;
      this.render();
    } catch (error) {
      this.showError(errorMessage(error));
    }
  }

  private collect(): { findings: string; impression: string; isPositive: boolean } {
    return {
      findings: sanitizeReportHtml(this.findings.innerHTML),
      impression: sanitizeReportHtml(this.impression.innerHTML),
      isPositive: this.positive.checked,
    };
  }

  private async save(): Promise<void> {
    const report = this.report;
    if (!report || (report.status !== 'draft' && report.status !== 'amending')) return;
    const { findings, impression, isPositive } = this.collect();
    if (!htmlToText(findings) || !htmlToText(impression)) {
      this.showError('影像所见和意见不能为空');
      return;
    }
    const clearing = report.template_payload != null;
    try {
      const updated = await updateReportDraft(
        report.id, report.revision, findings, impression, null,
        clearing ? null : report.template_payload, isPositive, clearing,
      );
      this.report = updated;
      el<HTMLButtonElement>('rw-save').disabled = true;
      this.showError(`草稿已保存（第 ${updated.revision} 版）`);
    } catch (error) {
      this.showError(errorMessage(error));
      await this.refresh();
    }
  }

  private async sign(): Promise<void> {
    await this.save();
    const report = this.report;
    if (!report || (report.status !== 'draft' && report.status !== 'amending')) return;
    if (!window.confirm('确认签发？签发后报告不可直接修改，需发起修订。')) return;
    try {
      await signReport(report.id, report.revision);
      await this.refresh();
    } catch (error) {
      this.showError(errorMessage(error));
      await this.refresh();
    }
  }

  private async amend(): Promise<void> {
    if (!this.report) return;
    const reason = window.prompt('修订原因（必填）');
    if (!reason?.trim()) { this.showError('修订原因不能为空'); return; }
    try {
      this.report = await beginReportAmendment(this.report.id, reason.trim());
      this.render();
    } catch (error) {
      this.showError(errorMessage(error));
      await this.refresh();
    }
  }
}

function contentForEditor(text: string, isStructured: boolean): string {
  return isStructured ? plainToHtml(text) : text;
}

function ageFromBirthDate(birthDate: string | null): string {
  if (!birthDate) return '';
  const digits = birthDate.replace(/[^0-9]/g, '');
  if (digits.length < 8) return '';
  const year = Number(digits.slice(0, 4));
  const month = Number(digits.slice(4, 6)) - 1;
  const day = Number(digits.slice(6, 8));
  const birth = new Date(year, month, day);
  if (Number.isNaN(birth.getTime())) return '';
  const now = new Date();
  let age = now.getFullYear() - birth.getFullYear();
  if (now.getMonth() < birth.getMonth() || (now.getMonth() === birth.getMonth() && now.getDate() < birth.getDate())) age -= 1;
  return age > 0 ? `${age} 岁` : '';
}

function errorMessage(error: unknown): string {
  if (typeof error === 'string') return error;
  if (error instanceof Error) return error.message;
  return String(error);
}
