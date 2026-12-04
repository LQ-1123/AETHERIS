import {
  approveReport,
  applyReportAiDraft,
  beginReportAmendment,
  createReport,
  examRequestForStudy,
  generateReportAiDraft,
  getReportContext,
  listenReportContext,
  listReportTemplates,
  listReports,
  listReportReviewEvents,
  listReportVersions,
  listStudySeries,
  returnReport,
  startReportReview,
  submitReport,
  updateReportDraft,
  type ReportWindowContext,
} from './api';
import { htmlToText, plainToHtml, sanitizeReportHtml } from './rich-text';
import { payloadFromTemplate, renderReportText, validatePayload } from './report-render';
import type {
  ChoiceValue,
  DiagnosticReport,
  ExamRequest,
  NumberValue,
  ReportReviewEvent,
  ReportTemplate,
  ReportVersion,
  StructuredPayload,
  TemplateField,
} from './types';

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
  returned: { text: '已退回', status: 'returned' },
  signed: { text: '已签发', status: 'signed' },
};

const BODY_PART_LABELS: Record<string, string> = {
  head: '头颅',
  chest: '胸部',
  abdomen: '腹部',
  cervical_spine: '颈椎',
  thoracic_spine: '胸椎',
  lumbar_spine: '腰椎',
  sinuses: '鼻窦',
  urinary_tract: '泌尿系',
  knee: '膝关节',
  pelvis: '骨盆',
  shoulder: '肩关节',
  hip: '髋关节',
  wrist: '腕关节',
  ankle: '踝关节',
  foot: '足部',
};

function bodyPartLabel(bodyPart: string): string {
  return BODY_PART_LABELS[bodyPart] ?? bodyPart;
}

export interface ReportWindowOptions {
  embedded?: boolean;
}

/** 报告工作台：支持嵌入主窗右侧临床停靠栏，也可弹出为双屏独立小窗。 */
export class ReportWindow {
  private readonly embedded: boolean;
  private context: ReportWindowContext | null = null;
  private report: DiagnosticReport | null = null;
  private versions: ReportVersion[] = [];
  private reviewEvents: ReportReviewEvent[] = [];
  private templates: ReportTemplate[] = [];
  private examRequest: ExamRequest | null = null;
  private busy = false;
  private lastEditor: 'findings' | 'impression' | null = null;
  private reviewEditing = false;
  private draftPayload: StructuredPayload | null = null;
  private aiMeta: string | null = null;
  private aiBusy = false;

  private readonly findings = el<HTMLDivElement>('rw-findings');
  private readonly impression = el<HTMLDivElement>('rw-impression');
  private readonly recommendation = el<HTMLDivElement>('rw-recommendation');
  private readonly structuredFindings = el<HTMLDivElement>('rw-structured-form');
  private readonly structuredImpression = el<HTMLDivElement>('rw-structured-impression');
  private readonly structuredRecommendation = el<HTMLDivElement>('rw-structured-recommendation');
  private readonly recommendationInputBlock = el<HTMLElement>('rw-recommendation-input');
  private readonly structuredEmpty = el<HTMLElement>('rw-structured-empty');
  private readonly recommendationBlock = el<HTMLElement>('rw-recommendation-block');
  private readonly positive = el<HTMLInputElement>('rw-positive');
  private readonly drawer = el<HTMLElement>('rw-drawer');

  constructor(options: ReportWindowOptions = {}) {
    this.embedded = Boolean(options.embedded);
    const imageButton = el<HTMLButtonElement>('rw-image');
    imageButton.hidden = this.embedded;
    imageButton.addEventListener('click', async () => {
      if (this.embedded) return;
      // 聚焦主窗（切回影像）
      if (typeof window !== 'undefined' && !(window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__) {
        window.close();
        return;
      }
      const { WebviewWindow } = await import('@tauri-apps/api/webviewWindow');
      const main = await WebviewWindow.getByLabel('main');
      await main?.setFocus();
    });
    if (!this.embedded && typeof window !== 'undefined') {
      window.addEventListener('pagehide', () => {
        try {
          new BroadcastChannel('aetheris.report-window-closed').postMessage(true);
        } catch {
          /* ignore */
        }
      });
    }
    el<HTMLButtonElement>('rw-save').addEventListener('click', () => void this.save());
    el<HTMLButtonElement>('rw-submit').addEventListener('click', () => void this.submit());
    el<HTMLButtonElement>('rw-review-start').addEventListener('click', () => void this.startReview());
    el<HTMLButtonElement>('rw-approve').addEventListener('click', () => void this.approve(false));
    el<HTMLButtonElement>('rw-modify').addEventListener('click', () => void this.modifyOrApprove());
    el<HTMLButtonElement>('rw-return').addEventListener('click', () => void this.returnToAuthor());
    el<HTMLButtonElement>('rw-amend').addEventListener('click', () => void this.amend());
    el<HTMLButtonElement>('rw-ai-generate').addEventListener('click', () => void this.generateAiDraft());
    el<HTMLButtonElement>('rw-template-btn').addEventListener('click', () => this.openTemplates());
    el<HTMLButtonElement>('rw-versions-btn').addEventListener('click', () => this.openVersions());
    el<HTMLButtonElement>('rw-drawer-close').addEventListener('click', () => { this.drawer.hidden = true; });
    this.positive.addEventListener('change', () => el<HTMLButtonElement>('rw-save').disabled = false);

    for (const editor of [this.findings, this.impression, this.recommendation]) {
      editor.addEventListener('focus', () => {
        this.lastEditor = editor === this.impression ? 'impression' : 'findings';
      });
      editor.addEventListener('input', () => {
        if (this.draftPayload) {
          const aiProvenance = this.draftPayload.narrative?.source === 'llm'
            ? { source: 'llm' as const, ai_run_id: this.draftPayload.narrative.ai_run_id }
            : { source: 'manual' as const };
          this.draftPayload.narrative = {
            findings: sanitizeReportHtml(this.findings.innerHTML),
            impression: sanitizeReportHtml(this.impression.innerHTML),
            recommendation: sanitizeReportHtml(this.recommendation.innerHTML) || null,
            ...aiProvenance,
          };
        }
        el<HTMLButtonElement>('rw-save').disabled = false;
      });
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

  async init(): Promise<void> {
    if (this.embedded) return;
    try {
      await listenReportContext((context) => void this.applyContext(context));
      const context = await getReportContext();
      if (context) await this.applyContext(context);
    } catch (error) {
      console.error('报告窗初始化失败', error);
      this.showError(`初始化失败：${errorMessage(error)}`);
    }
  }

  async setContext(context: ReportWindowContext | null): Promise<void> {
    if (!context) {
      this.context = null;
      this.report = null;
      this.examRequest = null;
      this.templates = [];
      this.versions = [];
      this.reviewEvents = [];
      this.reviewEditing = false;
      this.drawer.hidden = true;
      el('rw-title').textContent = '诊断报告';
      el('rw-patient-strip').textContent = '';
      el('rw-clinical-context').hidden = true;
      el('rw-workitem').hidden = true;
      this.renderEmpty();
      return;
    }
    await this.applyContext(context);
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
    }
  }

  private writable(): boolean {
    return this.context?.user.role === 'radiologist' || this.context?.user.role === 'admin';
  }

  async refresh(): Promise<void> {
    if (!this.context) return;
    if (this.busy) return;
    this.busy = true;
    try {
      const { studyUid, modality } = this.context;
      const [reports, templates, examRequest] = await Promise.all([
        listReports(studyUid),
        listReportTemplates(modality ?? undefined),
        examRequestForStudy(studyUid),
      ]);
      this.templates = templates;
      this.examRequest = examRequest;
      this.report = reports[0] ?? null;
      this.draftPayload = this.report?.template_payload ? structuredClone(this.report.template_payload) : null;
      this.aiMeta = null;
      this.versions = [];
      this.reviewEvents = [];
      if (this.report) {
        [this.versions, this.reviewEvents] = await Promise.all([
          this.report.status === 'signed' ? listReportVersions(this.report.id) : Promise.resolve([]),
          listReportReviewEvents(this.report.id),
        ]);
      }
      this.reviewEditing = false;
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

  private showSuccess(message: string): void {
    el('rw-workitem-text').textContent = message;
    el('rw-workitem').hidden = false;
  }

  private render(): void {
    this.renderClinicalContext();
    this.renderStatus();
    const report = this.report;
    if (!report) {
      if (this.context && this.writable()) this.renderNewDraft();
      else this.renderEmpty();
      return;
    }
    this.renderDocument(report);
    this.renderSignature(report);
  }

  private renderClinicalContext(): void {
    const node = el('rw-clinical-context');
    const request = this.examRequest;
    node.hidden = !request;
    node.replaceChildren();
    if (!request) return;
    const heading = document.createElement('strong'); heading.textContent = '申请信息';
    const indication = document.createElement('span'); indication.textContent = request.clinical_indication;
    const meta = document.createElement('small'); meta.textContent = `${request.request_type} · ${request.modality} · ${request.body_part} · 申请人 ${request.requested_by_name}`;
    node.append(heading, indication, meta);
  }

  private renderStatus(): void {
    const report = this.report;
    let key = 'pending';
    if (report) {
      if (report.status === 'signed') key = 'signed';
      else if (report.status === 'submitted') key = 'submitted';
      else if (report.status === 'under_review') key = 'under_review';
      else if (report.status === 'returned') key = 'returned';
      else if (report.author_id === this.context?.user.id) key = 'writing';
      else key = 'locked';
    }
    const mapping = STATUS_LABEL[key];
    const badge = el('rw-status');
    badge.textContent = mapping.text;
    badge.dataset.status = mapping.status;
    el<HTMLButtonElement>('rw-create').hidden = true;
    const sameAuthor = report?.author_id === this.context?.user.id;
    const reviewRole = this.context?.user.role === 'radiologist' || this.context?.user.role === 'admin';
    const canStart = report?.status === 'submitted' && report.can_review && !sameAuthor;
    // 未授予 review_report 时也显示入口，但置灰并给出明确原因，避免审核人误以为
    // “待审核”只是作者只读状态。真正的权限校验仍在后端完成。
    const reviewCandidate = report?.status === 'submitted' && reviewRole && !sameAuthor;
    const reviewStart = el<HTMLButtonElement>('rw-review-start');
    reviewStart.hidden = !(canStart || reviewCandidate);
    reviewStart.disabled = !canStart;
    reviewStart.title = canStart ? '开始审核' : '请管理员在账号管理中授予“可审核报告”权限';
    const workItemRow = el('rw-workitem');
    if (canStart || reviewCandidate) {
      workItemRow.hidden = false;
      el('rw-workitem-text').textContent = canStart
        ? '报告已提交，可开始审核'
        : '当前账号未授予审核权限，请管理员在账号管理中勾选“可审核报告”';
    } else if (report?.status === 'returned') {
      workItemRow.hidden = false;
      el('rw-workitem-text').textContent = sameAuthor
        ? `审核退回，请修改后重新提交。原因：${report.review_comment ?? '未记录'}`
        : `报告已退回作者修改。原因：${report.review_comment ?? '未记录'}`;
    } else if (report?.status === 'submitted' || report?.status === 'under_review') {
      workItemRow.hidden = false;
      el('rw-workitem-text').textContent = report.status === 'submitted'
        ? sameAuthor ? '已提交送审，作者不能审核自己的报告' : '已提交送审，报告只读'
        : `审核中${report.reviewer_name ? ` · ${report.reviewer_name}` : ''}`;
    } else {
      workItemRow.hidden = true;
    }
  }

  private renderEmpty(): void {
    this.draftPayload = null;
    this.findings.contentEditable = 'false';
    this.impression.contentEditable = 'false';
    this.recommendation.contentEditable = 'false';
    this.structuredFindings.hidden = true;
    this.structuredImpression.hidden = true;
    this.structuredRecommendation.hidden = true;
    this.recommendationInputBlock.hidden = true;
    this.structuredEmpty.hidden = false;
    this.recommendationBlock.hidden = true;
    this.findings.textContent = '';
    this.impression.textContent = '';
    this.recommendation.textContent = '';
    this.positive.disabled = true;
    this.positive.checked = false;
    el('rw-author').textContent = '--';
    el('rw-reviewer').textContent = '--';
    el<HTMLButtonElement>('rw-save').hidden = true;
    el<HTMLButtonElement>('rw-amend').hidden = true;
    el<HTMLButtonElement>('rw-submit').hidden = true;
    el<HTMLButtonElement>('rw-approve').hidden = true;
    el<HTMLButtonElement>('rw-modify').hidden = true;
    el<HTMLButtonElement>('rw-return').hidden = true;
    el<HTMLButtonElement>('rw-ai-generate').hidden = true;
    this.aiMeta = null;
    this.renderAiMeta(null);
    el('rw-review-comment-row').hidden = true;
  }

  private renderPayloadOrFreeform(
    payload: StructuredPayload | null,
    editable: boolean,
    fallbackFindings: string,
    fallbackImpression: string,
    fallbackRecommendation: string,
  ): void {
    if (payload) {
      this.structuredEmpty.hidden = true;
      this.draftPayload = this.draftPayload ?? structuredClone(payload);
      this.renderStructuredForms(this.draftPayload, editable);
      const rendered = renderReportText(this.draftPayload);
      this.findings.hidden = false;
      this.impression.hidden = false;
      this.recommendation.hidden = false;
      this.findings.innerHTML = editorHtml(rendered.findings);
      this.impression.innerHTML = editorHtml(rendered.impression);
      this.recommendation.innerHTML = editorHtml(rendered.recommendation);
      this.recommendationBlock.hidden = !this.draftPayload.structure.sections.some(
        (section) => section.id === 'recommendation' && section.fields.length > 0,
      );
      this.recommendationInputBlock.hidden = this.structuredRecommendation.hidden;
    } else {
      this.structuredEmpty.hidden = false;
      this.findings.hidden = false;
      this.impression.hidden = false;
      this.recommendation.hidden = false;
      this.structuredFindings.hidden = true;
      this.structuredImpression.hidden = true;
      this.structuredRecommendation.hidden = true;
      this.recommendationInputBlock.hidden = true;
      this.recommendationBlock.hidden = true;
      this.findings.innerHTML = sanitizeReportHtml(contentForEditor(fallbackFindings, false));
      this.impression.innerHTML = sanitizeReportHtml(contentForEditor(fallbackImpression, false));
      this.recommendation.innerHTML = sanitizeReportHtml(contentForEditor(fallbackRecommendation, false));
    }
    // 模板字段填写后由结构化值驱动预览；AI 生成自然语言或无模板时，预览框直接可编辑。
    const structured = Boolean(payload);
    const narrativeEditable = editable && (!structured || Boolean(payload?.narrative));
    this.findings.contentEditable = narrativeEditable ? 'true' : 'false';
    this.impression.contentEditable = narrativeEditable ? 'true' : 'false';
    this.recommendation.contentEditable = narrativeEditable ? 'true' : 'false';
  }

  private renderNewDraft(): void {
    if (!this.draftPayload && this.templates[0]) {
      this.draftPayload = payloadFromTemplate(this.templates[0]);
    }
    this.renderPayloadOrFreeform(this.draftPayload, true, '', '', '');
    this.positive.disabled = false;
    this.positive.checked = false;
    el('rw-author').textContent = this.context?.user.displayName?.trim() || this.context?.user.username || '--';
    el('rw-reviewer').textContent = '--';
    const saveButton = el<HTMLButtonElement>('rw-save');
    saveButton.hidden = false;
    saveButton.disabled = false;
    el<HTMLButtonElement>('rw-submit').hidden = false;
    el<HTMLButtonElement>('rw-amend').hidden = true;
    el<HTMLButtonElement>('rw-approve').hidden = true;
    el<HTMLButtonElement>('rw-modify').hidden = true;
    el<HTMLButtonElement>('rw-return').hidden = true;
    el('rw-review-comment-row').hidden = true;
    const aiButton = el<HTMLButtonElement>('rw-ai-generate');
    aiButton.hidden = !this.draftPayload;
    aiButton.disabled = this.aiBusy;
    this.renderAiMeta(this.draftPayload);
  }

  private renderDocument(report: DiagnosticReport): void {
    // 草稿即锁：只有作者本人能编辑 draft/amending。
    const isAuthorDraft = (report.status === 'draft' || report.status === 'returned' || report.status === 'amending')
      && report.author_id === this.context?.user.id;
    const isAssignedReviewer = report.status === 'under_review'
      && report.reviewer_id === this.context?.user.id && report.can_review;
    const editable = isAuthorDraft || (isAssignedReviewer && this.reviewEditing);
    const payload = this.draftPayload ?? report.template_payload;
    if (payload && !this.draftPayload) {
      this.draftPayload = structuredClone(payload);
    }
    this.renderPayloadOrFreeform(
      this.draftPayload,
      editable,
      report.findings,
      report.impression,
      report.recommendation ?? '',
    );
    this.positive.disabled = !editable;
    this.positive.checked = report.is_positive;
    el<HTMLButtonElement>('rw-save').hidden = !editable;
    el<HTMLButtonElement>('rw-submit').hidden = !isAuthorDraft;
    el<HTMLButtonElement>('rw-amend').hidden = report.status !== 'signed';
    el<HTMLButtonElement>('rw-approve').hidden = !isAssignedReviewer || this.reviewEditing;
    const modify = el<HTMLButtonElement>('rw-modify');
    modify.hidden = !isAssignedReviewer;
    modify.textContent = this.reviewEditing ? '确认修改并签发' : '修改后签发';
    el('rw-review-comment-row').hidden = !isAssignedReviewer;
    el<HTMLButtonElement>('rw-return').hidden = !isAssignedReviewer;
    if (!isAssignedReviewer) el<HTMLTextAreaElement>('rw-review-comment').value = report.review_comment ?? '';
    el<HTMLButtonElement>('rw-save').disabled = true;
    const aiButton = el<HTMLButtonElement>('rw-ai-generate');
    aiButton.hidden = !(Boolean(payload) && isAuthorDraft);
    aiButton.disabled = this.aiBusy;
    this.renderAiMeta(payload);
  }

  private renderSignature(report: DiagnosticReport): void {
    el('rw-author').textContent = report.author_name || '--';
    el('rw-reviewer').textContent = report.reviewer_modified && report.reviewer_name
      ? `${report.reviewer_name}（已修改）`
      : report.reviewer_name ?? '--';
  }

  private renderAiMeta(payload: StructuredPayload | null): void {
    const node = el<HTMLElement>('rw-ai-meta');
    const text = this.aiMeta ?? (payload?.narrative?.source === 'llm' ? 'AI 草稿 · 请审核并修改' : null);
    node.textContent = text ?? '';
    node.hidden = !text;
  }

  private async generateAiDraft(): Promise<void> {
    const report = this.report;
    const payload = this.draftPayload;
    const editable = Boolean(payload) && (report
      ? ['draft', 'returned', 'amending'].includes(report.status)
        && report.author_id === this.context?.user.id
      : this.writable());
    if (!editable || !payload) return;
    const validation = validatePayload(payload);
    if (!validation.ok) {
      this.showError(validation.errors.slice(0, 3).join('；'));
      return;
    }
    // 先保存结构化字段，服务端以保存后的 revision 作为 AI 输入边界。
    if (!(await this.save())) return;
    const current = this.report;
    const draftPayload = this.draftPayload;
    if (!current || !draftPayload) return;
    this.aiBusy = true;
    this.renderAiMeta(this.draftPayload);
    el<HTMLButtonElement>('rw-ai-generate').disabled = true;
    try {
      const draft = await generateReportAiDraft(
        current.id,
        current.revision,
        typeof crypto?.randomUUID === 'function' ? crypto.randomUUID() : `ai-${Date.now()}`,
      );
      draftPayload.narrative = {
        findings: draft.findings,
        impression: draft.impression,
        recommendation: draft.recommendation,
        source: 'llm',
        ai_run_id: draft.run_id,
      };
      this.aiMeta = `AI 草稿 · ${draft.provider} · ${draft.model_version} · 请审核`;
      this.renderDocument(current);
      el<HTMLButtonElement>('rw-save').disabled = false;
      this.showSuccess('AI 已填入报告正文，请直接修改文字并保存。AI 不会自动签发。');
    } catch (error) {
      this.showError(errorMessage(error));
    } finally {
      this.aiBusy = false;
      this.renderAiMeta(this.draftPayload);
      el<HTMLButtonElement>('rw-ai-generate').disabled = false;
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
        heading.textContent = bodyPartLabel(group);
        body.append(heading);
        for (const template of list) {
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'report-template-item';
          button.textContent = `${template.name}${template.source?.review_status === 'needs_local_radiology_review' ? ' · 待本地审核' : ''}`;
          button.addEventListener('click', () => {
            this.applyTemplate(template);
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
    if (this.versions.length === 0 && this.reviewEvents.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'report-template-empty';
      empty.textContent = '暂无版本';
      body.append(empty);
    } else {
      const actionText: Record<string, string> = {
        submitted: '提交送审', review_started: '开始审核', reviewer_modified: '审核人修改',
        approved: '审核通过并签发', rejected: '历史退回', returned: '退回作者修改',
      };
      for (const event of this.reviewEvents) {
        const item = document.createElement('div');
        item.className = 'report-timeline-item';
        const comment = event.comment ? ` · ${event.comment}` : '';
        item.textContent = `${actionText[event.action] ?? event.action} · ${event.actor_name} · ${new Date(event.created_at).toLocaleString()}${comment}`;
        body.append(item);
      }
      for (const version of this.versions) {
        const item = document.createElement('div');
        item.className = 'report-version-title';
        item.textContent = `v${version.version_number} · ${new Date(version.signed_at).toLocaleString()}${version.is_positive ? ' · 阳性' : ''}`;
        body.append(item);
      }
    }
    this.drawer.hidden = false;
  }

  private applyTemplate(template: ReportTemplate): void {
    const report = this.report;
    const editable = report
      ? ['draft', 'returned', 'amending'].includes(report.status)
        && report.author_id === this.context?.user.id
      : this.writable();
    if (!editable) {
      this.showError('当前报告不可编辑，需先退回或修订');
      return;
    }
    if (this.draftPayload && !window.confirm('切换模板会清空当前结构化字段内容，是否继续？')) return;
    this.draftPayload = payloadFromTemplate(template);
    if (report) this.renderDocument(report);
    else this.renderNewDraft();
    el<HTMLButtonElement>('rw-save').disabled = false;
    this.showSuccess(`已载入模板「${template.name}」，请完成必填字段并保存。`);
  }

  private renderStructuredForms(payload: StructuredPayload, editable: boolean): void {
    const bySection = new Map(payload.structure.sections.map((section) => [section.id, section]));
    this.renderStructuredSection(this.structuredFindings, bySection.get('findings')?.fields ?? [], payload, editable);
    this.renderStructuredSection(this.structuredImpression, bySection.get('impression')?.fields ?? [], payload, editable);
    this.renderStructuredSection(this.structuredRecommendation, bySection.get('recommendation')?.fields ?? [], payload, editable);
    this.structuredFindings.hidden = false;
    this.structuredImpression.hidden = false;
    this.structuredRecommendation.hidden = (bySection.get('recommendation')?.fields.length ?? 0) === 0;
    this.recommendationBlock.hidden = this.structuredRecommendation.hidden;
  }

  private renderStructuredSection(
    container: HTMLElement,
    fields: TemplateField[],
    payload: StructuredPayload,
    editable: boolean,
  ): void {
    container.replaceChildren();
    for (const field of fields) {
      const label = document.createElement('label');
      label.className = `rw-structured-field rw-field-${field.kind}`;
      const caption = document.createElement('span');
      caption.textContent = `${field.label}${field.required ? ' *' : ''}`;
      label.append(caption);
      const key = this.fieldKeyFor(payload, field);
      const value = payload.values[key];
      const control = this.createStructuredControl(field, key, value, editable, payload);
      label.append(control);
      container.append(label);
    }
  }

  private fieldKeyFor(payload: StructuredPayload, field: TemplateField): string {
    const section = payload.structure.sections.find((candidate) => candidate.fields.some((item) => item.id === field.id));
    return `${section?.id ?? 'findings'}.${field.id}`;
  }

  private createStructuredControl(
    field: TemplateField,
    key: string,
    value: unknown,
    editable: boolean,
    payload: StructuredPayload,
  ): HTMLElement {
    if (field.kind === 'choice') {
      const wrap = document.createElement('div');
      wrap.className = 'rw-choice-control';
      const select = document.createElement('select');
      select.disabled = !editable;
      select.dataset.payloadKey = key;
      const empty = document.createElement('option'); empty.value = ''; empty.textContent = '请选择'; select.append(empty);
      for (const option of field.options ?? []) {
        const item = document.createElement('option'); item.value = option.id; item.textContent = option.label; select.append(item);
      }
      select.value = (value as ChoiceValue | undefined)?.choice ?? '';
      const detail = document.createElement('input');
      detail.type = 'text'; detail.placeholder = '补充部位、大小、数量、程度或与既往比较'; detail.disabled = !editable;
      detail.dataset.payloadDetail = key;
      detail.value = (value as ChoiceValue | undefined)?.description ?? '';
      const sync = (fromUser = false) => {
        if (!select.value) delete payload.values[key];
        else payload.values[key] = { choice: select.value, ...(detail.value.trim() ? { description: detail.value.trim() } : {}) } satisfies ChoiceValue;
        if (fromUser) delete payload.narrative;
        detail.hidden = !field.options?.find((option) => option.id === select.value)?.expands;
        el<HTMLButtonElement>('rw-save').disabled = false;
      };
      select.addEventListener('change', () => sync(true)); detail.addEventListener('input', () => sync(true)); sync();
      wrap.append(select, detail); return wrap;
    }
    const input = document.createElement(field.kind === 'number' ? 'input' : 'textarea');
    input.dataset.payloadKey = key;
    input.disabled = !editable;
    if (field.kind === 'number') {
      (input as HTMLInputElement).type = 'number';
      if (field.min != null) (input as HTMLInputElement).min = String(field.min);
      if (field.max != null) (input as HTMLInputElement).max = String(field.max);
      if (field.unit) input.setAttribute('aria-label', `${field.label}（${field.unit}）`);
      const number = (value as NumberValue | undefined)?.value;
      (input as HTMLInputElement).value = number == null ? '' : String(number);
    } else {
      (input as HTMLTextAreaElement).rows = field.label.length > 12 ? 2 : 1;
      input.value = typeof value === 'string' ? value : '';
    }
    input.addEventListener('input', () => {
      const raw = input.value.trim();
      if (!raw) delete payload.values[key];
      else payload.values[key] = field.kind === 'number' ? { value: Number(raw) } satisfies NumberValue : raw;
      delete payload.narrative;
      el<HTMLButtonElement>('rw-save').disabled = false;
    });
    return input;
  }

  private collect(): { findings: string; impression: string; recommendation: string | null; payload: StructuredPayload | null; isPositive: boolean } {
    if (this.draftPayload) {
      const validation = validatePayload(this.draftPayload);
      if (!validation.ok) {
        this.showError(validation.errors.slice(0, 3).join('；'));
        return { findings: '', impression: '', recommendation: null, payload: null, isPositive: this.positive.checked };
      }
      const rendered = renderReportText(this.draftPayload);
      return {
        findings: rendered.findings,
        impression: rendered.impression,
        recommendation: rendered.recommendation || null,
        payload: this.draftPayload,
        isPositive: this.positive.checked,
      };
    }
    return {
      findings: sanitizeReportHtml(this.findings.innerHTML),
      impression: sanitizeReportHtml(this.impression.innerHTML),
      recommendation: sanitizeReportHtml(this.recommendation.innerHTML) || null,
      payload: null,
      isPositive: this.positive.checked,
    };
  }

  private async save(): Promise<boolean> {
    let report = this.report;
    const writableExisting = report && ['draft', 'returned', 'amending'].includes(report.status);
    if (!report && !this.writable()) return false;
    if (report && !writableExisting) return false;
    const { findings, impression, recommendation, payload, isPositive } = this.collect();
    if (!htmlToText(findings) || !htmlToText(impression)) {
      this.showError('影像所见和意见不能为空');
      return false;
    }
    try {
      if (!report) {
        if (!this.context) return false;
        const series = await listStudySeries(this.context.studyUid);
        const seriesUids = series.map((entry) => entry.series_uid);
        report = await createReport(this.context.studyUid, seriesUids, payload, isPositive);
        this.report = report;
      }
      const clearing = payload == null && report.template_payload != null;
      const updated = await updateReportDraft(
        report.id, report.revision, findings, impression, recommendation,
        payload, isPositive, clearing,
      );
      this.report = updated;
      this.draftPayload = updated.template_payload ? structuredClone(updated.template_payload) : null;
      this.renderStatus();
      this.renderSignature(updated);
      const aiRunId = payload?.narrative?.source === 'llm' ? payload.narrative.ai_run_id : undefined;
      if (aiRunId) {
        try {
          await applyReportAiDraft(updated.id, aiRunId);
        } catch (error) {
          // 草稿已经保存，provenance 标记失败时提示医生但不回滚临床文本。
          this.showError(`草稿已保存，但 AI 采用记录未写入：${errorMessage(error)}`);
        }
      }
      el<HTMLButtonElement>('rw-save').disabled = true;
      if (!aiRunId) this.showSuccess(`草稿已保存（第 ${updated.revision} 版）`);
      return true;
    } catch (error) {
      this.showError(errorMessage(error));
      await this.refresh();
      return false;
    }
  }

  private async submit(): Promise<void> {
    // 提交必须以本次保存成功为前提，不能在校验或网络失败后误提交数据库中的旧草稿。
    if (!(await this.save())) return;
    const report = this.report;
    if (!report || !['draft', 'returned', 'amending'].includes(report.status)) return;
    if (!window.confirm('确认提交送审？提交后在审核完成前报告为只读。')) return;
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
      await startReportReview(report.id, report.revision);
      await this.refresh();
    } catch (error) {
      this.showError(errorMessage(error));
      await this.refresh();
    }
  }

  private async modifyOrApprove(): Promise<void> {
    if (!this.reviewEditing) {
      if (this.draftPayload) {
        this.showError('结构化报告需由原作者修改字段；请填写审核意见后退回，避免文本与结构化数据不一致。');
        return;
      }
      this.reviewEditing = true;
      if (this.report) this.renderDocument(this.report);
      this.findings.focus();
      return;
    }
    await this.approve(true);
  }

  private async returnToAuthor(): Promise<void> {
    const report = this.report;
    if (!report || report.status !== 'under_review') return;
    const textarea = el<HTMLTextAreaElement>('rw-review-comment');
    const reason = textarea.value.trim();
    if (!reason) {
      this.showError('退回原因不能为空，请先填写审核意见');
      textarea.focus();
      return;
    }
    if (!window.confirm('确认退回原作者修改？作者修改后必须重新提交审核。')) return;
    try {
      await returnReport(report.id, report.revision, reason);
      await this.refresh();
    } catch (error) {
      this.showError(errorMessage(error));
      await this.refresh();
    }
  }

  private async approve(modified: boolean): Promise<void> {
    const report = this.report;
    if (!report || report.status !== 'under_review') return;
    const reviewComment = el<HTMLTextAreaElement>('rw-review-comment').value.trim() || null;
    const collected = modified ? this.collect() : null;
    if (modified && collected && (!htmlToText(collected.findings) || !htmlToText(collected.impression))) {
      this.showError('影像所见和意见不能为空');
      return;
    }
    const prompt = modified ? '确认以修改后的内容签发？原作者将记录一次审核修正。' : '确认报告无需修改并直接签发？';
    if (!window.confirm(prompt)) return;
    try {
      await approveReport(
        report.id,
        report.revision,
        modified,
        collected ? { findings: collected.findings, impression: collected.impression, recommendation: collected.recommendation } : null,
        reviewComment,
      );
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

function editorHtml(text: string): string {
  return /<\/?(?:p|br|b|strong|i|em|u|ul|ol|li)(?:\s|>)/i.test(text)
    ? sanitizeReportHtml(text)
    : plainToHtml(text);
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
