import { listQueueStudies, listStudyQc, listStudySeries, type QueueStudyFilters } from './api';
import { formatPersonName } from './dicom-name';
import type { LocalLibraryItem } from './local-library';
import type { QueueStudyRow, RemoteSeriesSummary, StudyQcQueueRow } from './types';
import { Edit3, FolderOpen, Trash2, createIcons } from 'lucide';

const PAGE_SIZE = 50;

export type QueueSourceTab = 'hospital' | 'local';
export type QueueTechScope = 'all' | 'unbound' | 'discarded';

export interface QueuePageOptions {
  openStudy: (
    row: QueueStudyRow,
    seriesUid: string,
    series: RemoteSeriesSummary[],
  ) => Promise<boolean>;
  recommendSeries: (series: RemoteSeriesSummary[]) => RemoteSeriesSummary | null;
  canEditTags: () => boolean;
  editStudyTags: (row: QueueStudyRow) => Promise<void>;
  getLocalEntries: () => LocalLibraryItem[];
  openLocalEntry: (item: LocalLibraryItem) => Promise<boolean>;
  removeLocalEntry: (item: LocalLibraryItem) => Promise<void>;
  onSourceChange?: (source: QueueSourceTab) => void;
}

type QueueSort = NonNullable<QueueStudyFilters['sort']>;

const STATUS_LABELS: Record<string, string> = {
  pending: '待书写',
  writing: '书写中',
  locked: '已锁定',
  submitted: '待审核',
  under_review: '审核中',
  signed: '已签发',
};

const required = <T extends HTMLElement>(id: string): T => {
  const element = document.getElementById(id);
  if (!element) throw new Error(`缺少队列页面元素: ${id}`);
  return element as T;
};

const text = (value: string | null | undefined, fallback = '--'): string => {
  const trimmed = value?.trim();
  return trimmed ? trimmed : fallback;
};

const formatDate = (value: string | null): string => value ?? '--';

const formatTime = (value: string | null): string => {
  if (!value) return '';
  return value.slice(0, 8);
};

const statusLabel = (status: string): string => STATUS_LABELS[status] ?? status;

export class QueuePage {
  private readonly root = required<HTMLElement>('queue-page');
  private readonly workspace = required<HTMLElement>('workspace');
  private readonly seriesNavigator = document.getElementById('series-navigator');
  private readonly body = required<HTMLElement>('queue-body');
  private readonly status = required<HTMLElement>('queue-status');
  private readonly count = required<HTMLElement>('queue-count');
  private readonly pageLabel = required<HTMLElement>('queue-page-label');
  private readonly form = required<HTMLFormElement>('queue-filters');
  private readonly query = required<HTMLInputElement>('queue-query');
  private readonly dateFrom = required<HTMLInputElement>('queue-date-from');
  private readonly dateTo = required<HTMLInputElement>('queue-date-to');
  private readonly modality = required<HTMLSelectElement>('queue-modality');
  private readonly bodyPart = required<HTMLInputElement>('queue-body-part');
  private readonly reportStatus = required<HTMLSelectElement>('queue-report-status');
  private readonly institution = required<HTMLInputElement>('queue-institution');
  private readonly techScope = required<HTMLSelectElement>('queue-tech-scope');
  private readonly moreFiltersPanel = required<HTMLElement>('queue-more-filters-panel');
  private readonly moreFiltersButton = required<HTMLButtonElement>('queue-more-filters-btn');
  private readonly filtersApplyButton = required<HTMLButtonElement>('queue-filters-apply');
  private readonly filtersResetButton = required<HTMLButtonElement>('queue-filters-reset');
  private readonly hospitalTabButton = required<HTMLButtonElement>('queue-source-hospital');
  private readonly localTabButton = required<HTMLButtonElement>('queue-source-local');
  private readonly hospitalView = required<HTMLElement>('queue-hospital-view');
  private readonly localView = required<HTMLElement>('queue-local-view');
  private readonly localBody = required<HTMLElement>('queue-local-body');
  private readonly localEmpty = required<HTMLElement>('queue-local-empty');
  private readonly viewHeading = required<HTMLElement>('queue-view-heading');
  private readonly refreshButton = required<HTMLButtonElement>('queue-refresh');
  private readonly previousButton = required<HTMLButtonElement>('queue-previous');
  private readonly nextButton = required<HTMLButtonElement>('queue-next');
  private readonly openStudy: QueuePageOptions['openStudy'];
  private readonly recommendSeries: QueuePageOptions['recommendSeries'];
  private readonly canEditTags: QueuePageOptions['canEditTags'];
  private readonly editStudyTags: QueuePageOptions['editStudyTags'];
  private readonly getLocalEntries: QueuePageOptions['getLocalEntries'];
  private readonly openLocalEntry: QueuePageOptions['openLocalEntry'];
  private readonly removeLocalEntry: QueuePageOptions['removeLocalEntry'];
  private readonly onSourceChange: QueuePageOptions['onSourceChange'];
  private page = 0;
  private hasNext = false;
  private loading = false;
  private opening = false;
  private opened = false;
  private dirty = false;
  private sourceTab: QueueSourceTab = 'hospital';
  private showTechScope = false;
  private sort: QueueSort = 'study_date';
  private order: 'asc' | 'desc' = 'desc';
  private selectedStudyUid: string | null = null;
  private discardedByStudy = new Map<string, StudyQcQueueRow>();

  constructor(options: QueuePageOptions) {
    this.openStudy = options.openStudy;
    this.recommendSeries = options.recommendSeries;
    this.canEditTags = options.canEditTags;
    this.editStudyTags = options.editStudyTags;
    this.getLocalEntries = options.getLocalEntries;
    this.openLocalEntry = options.openLocalEntry;
    this.removeLocalEntry = options.removeLocalEntry;
    this.onSourceChange = options.onSourceChange;
    this.form.addEventListener('submit', (event) => {
      event.preventDefault();
      this.page = 0;
      void this.load();
    });
    this.modality.addEventListener('change', () => {
      this.page = 0;
      void this.load();
    });
    this.reportStatus.addEventListener('change', () => {
      this.page = 0;
      void this.load();
    });
    this.techScope.addEventListener('change', () => {
      this.page = 0;
      void this.load();
    });
    this.filtersApplyButton.addEventListener('click', () => {
      this.moreFiltersPanel.hidden = true;
      this.moreFiltersButton.setAttribute('aria-expanded', 'false');
      this.page = 0;
      void this.load();
    });
    this.filtersResetButton.addEventListener('click', () => {
      this.dateFrom.value = '';
      this.dateTo.value = '';
      this.bodyPart.value = '';
      this.institution.value = '';
      this.query.value = '';
      this.modality.value = '';
      this.reportStatus.value = '';
      this.techScope.value = 'all';
      this.moreFiltersPanel.hidden = true;
      this.moreFiltersButton.setAttribute('aria-expanded', 'false');
      this.page = 0;
      void this.load();
    });
    this.hospitalTabButton.addEventListener('click', () => this.setSourceTab('hospital'));
    this.localTabButton.addEventListener('click', () => this.setSourceTab('local'));
    this.refreshButton.addEventListener('click', () => {
      if (this.sourceTab === 'local') this.renderLocal();
      else void this.load();
    });
    this.previousButton.addEventListener('click', () => {
      if (this.page === 0 || this.loading) return;
      this.page -= 1;
      void this.load();
    });
    this.nextButton.addEventListener('click', () => {
      if (!this.hasNext || this.loading) return;
      this.page += 1;
      void this.load();
    });
    for (const header of this.root.querySelectorAll<HTMLButtonElement>('[data-queue-sort]')) {
      header.addEventListener('click', () => {
        const requested = header.dataset.queueSort as QueueSort | undefined;
        if (!requested) return;
        if (this.sort === requested) this.order = this.order === 'desc' ? 'asc' : 'desc';
        else {
          this.sort = requested;
          this.order = requested === 'study_date' ? 'desc' : 'asc';
        }
        this.page = 0;
        this.updateSortIndicators();
        void this.load();
      });
    }
  }

  open(source?: QueueSourceTab): void {
    this.opened = true;
    this.root.hidden = false;
    this.workspace.hidden = true;
    if (this.seriesNavigator) this.seriesNavigator.hidden = true;
    if (source) this.sourceTab = source;
    this.updateSortIndicators();
    this.syncSourceUi();
    if (this.sourceTab === 'local') {
      this.renderLocal();
    } else if (this.dirty || this.body.children.length === 0) {
      this.dirty = false;
      void this.load();
    }
  }

  close(): void {
    this.opened = false;
    this.root.hidden = true;
    this.workspace.hidden = false;
    if (this.seriesNavigator) this.seriesNavigator.hidden = false;
  }

  isOpen(): boolean {
    return this.opened;
  }

  markDirty(): void {
    this.dirty = true;
  }

  setRoleCapabilities(options: { canManageRequests: boolean; isLoggedIn: boolean }): void {
    this.showTechScope = options.canManageRequests;
    this.techScope.hidden = !this.showTechScope || this.sourceTab === 'local';
    if (!this.showTechScope) this.techScope.value = 'all';
    this.hospitalTabButton.disabled = !options.isLoggedIn;
    if (!options.isLoggedIn && this.sourceTab === 'hospital') {
      this.setSourceTab('local');
    }
  }

  setSourceTab(source: QueueSourceTab): void {
    if (source === 'hospital' && this.hospitalTabButton.disabled) return;
    this.sourceTab = source;
    this.syncSourceUi();
    this.onSourceChange?.(source);
    if (!this.opened) return;
    if (source === 'local') {
      this.renderLocal();
    } else {
      this.dirty = false;
      void this.load();
    }
  }

  refresh(): void {
    if (!this.opened) {
      this.dirty = true;
      return;
    }
    if (this.sourceTab === 'local') this.renderLocal();
    else void this.load();
  }

  renderLocal(): void {
    const entries = this.getLocalEntries();
    this.localBody.replaceChildren(...entries.map((item) => this.renderLocalRow(item)));
    this.localEmpty.hidden = entries.length > 0;
    this.count.textContent = `本地 ${entries.length} 项`;
    createIcons({ icons: { FolderOpen, Trash2 } });
  }

  private syncSourceUi(): void {
    const isLocal = this.sourceTab === 'local';
    this.hospitalTabButton.classList.toggle('active', !isLocal);
    this.hospitalTabButton.setAttribute('aria-selected', String(!isLocal));
    this.localTabButton.classList.toggle('active', isLocal);
    this.localTabButton.setAttribute('aria-selected', String(isLocal));
    this.hospitalView.hidden = isLocal;
    this.localView.hidden = !isLocal;
    this.form.hidden = isLocal;
    this.techScope.hidden = isLocal || !this.showTechScope;
    this.viewHeading.textContent = isLocal ? '本地临时影像（不入库）' : '医院患者队列';
  }

  private filters(): QueueStudyFilters {
    return {
      query: this.query.value.trim(),
      modality: this.modality.value,
      bodyPart: this.bodyPart.value.trim(),
      reportStatus: this.reportStatus.value,
      institution: this.institution.value.trim(),
      dateFrom: this.dateFrom.value,
      dateTo: this.dateTo.value,
      sort: this.sort,
      order: this.order,
    };
  }

  private async load(): Promise<void> {
    if (this.loading) return;
    this.loading = true;
    this.refreshButton.disabled = true;
    this.previousButton.disabled = true;
    this.nextButton.disabled = true;
    this.root.setAttribute('aria-busy', 'true');
    this.status.textContent = '正在加载检查...';
    const scope = (this.showTechScope ? this.techScope.value : 'all') as QueueTechScope;
    try {
      let rows: QueueStudyRow[];
      this.discardedByStudy.clear();
      if (scope === 'discarded') {
        const qcRows = await listStudyQc('qc_failed', PAGE_SIZE + 1, this.page * PAGE_SIZE);
        this.hasNext = qcRows.length > PAGE_SIZE;
        const pageSlice = qcRows.slice(0, PAGE_SIZE);
        rows = pageSlice.map((qc) => {
          this.discardedByStudy.set(qc.study_uid, qc);
          return {
            study_uid: qc.study_uid,
            patient_key: 0,
            patient_id: qc.patient_id,
            patient_name: qc.patient_name,
            patient_sex: null,
            patient_birth_date: null,
            study_date: qc.study_date,
            study_time: qc.study_time,
            modalities: qc.modalities,
            body_parts: [],
            description: qc.description,
            report_status: 'pending' as const,
            institution_name: qc.source_devices.join(' / ') || null,
            series_count: qc.series_count,
            has_exam_request: qc.has_exam_request,
          };
        });
      } else if (scope === 'unbound') {
        const fetched = await listQueueStudies(this.filters(), 200, 0);
        const filtered = fetched.filter((row) => !row.has_exam_request);
        const start = this.page * PAGE_SIZE;
        this.hasNext = filtered.length > start + PAGE_SIZE;
        rows = filtered.slice(start, start + PAGE_SIZE);
      } else {
        const fetched = await listQueueStudies(this.filters(), PAGE_SIZE + 1, this.page * PAGE_SIZE);
        this.hasNext = fetched.length > PAGE_SIZE;
        rows = fetched.slice(0, PAGE_SIZE);
      }
      this.render(rows);
      this.status.textContent = rows.length === 0 ? '没有匹配的检查' : '';
    } catch (error) {
      this.body.replaceChildren();
      this.count.textContent = '';
      this.status.textContent = error instanceof Error ? error.message : String(error);
      this.hasNext = false;
    } finally {
      this.loading = false;
      this.refreshButton.disabled = false;
      this.previousButton.disabled = this.page === 0;
      this.nextButton.disabled = !this.hasNext;
      this.pageLabel.textContent = `第 ${this.page + 1} 页`;
      if (!this.opening) this.root.removeAttribute('aria-busy');
    }
  }

  private render(rows: QueueStudyRow[]): void {
    this.body.replaceChildren(...rows.map((row) => this.renderRow(row)));
    this.count.textContent = rows.length ? `本页 ${rows.length} 项` : '本页 0 项';
    this.pageLabel.textContent = `第 ${this.page + 1} 页`;
    this.previousButton.disabled = this.page === 0;
    this.nextButton.disabled = !this.hasNext;
    createIcons({ icons: { Edit3 } });
  }

  private renderRow(row: QueueStudyRow): HTMLTableRowElement {
    const element = document.createElement('tr');
    element.dataset.studyUid = row.study_uid;
    element.tabIndex = 0;
    if (row.study_uid === this.selectedStudyUid) element.classList.add('is-selected');
    element.addEventListener('click', () => {
      this.selectedStudyUid = row.study_uid;
      for (const item of this.body.querySelectorAll('tr')) item.classList.remove('is-selected');
      element.classList.add('is-selected');
    });
    element.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        void this.openRow(row);
      }
    });
    element.addEventListener('dblclick', (event) => {
      event.preventDefault();
      void this.openRow(row);
    });

    const patient = document.createElement('td');
    patient.className = 'queue-patient-cell';
    const patientName = document.createElement('strong');
    patientName.textContent = formatPersonName(row.patient_name) || '--';
    const patientId = document.createElement('small');
    patientId.textContent = text(row.patient_id);
    patient.append(patientName, patientId);

    const date = document.createElement('td');
    date.className = 'queue-date-cell';
    const dateText = document.createElement('strong');
    dateText.textContent = formatDate(row.study_date);
    const timeText = document.createElement('small');
    timeText.textContent = formatTime(row.study_time);
    date.append(dateText, timeText);

    const modality = document.createElement('td');
    modality.className = 'queue-modality-cell';
    for (const value of row.modalities.length ? row.modalities : ['--']) {
      const badge = document.createElement('span');
      badge.className = 'queue-modality-badge';
      badge.textContent = value;
      modality.append(badge);
    }

    const study = document.createElement('td');
    study.className = 'queue-study-cell';
    const bodyParts = document.createElement('strong');
    bodyParts.textContent = row.body_parts.length ? row.body_parts.join(' / ') : '部位未记录';
    const description = document.createElement('small');
    description.textContent = text(row.description, '检查描述未记录');
    study.append(bodyParts, description);
    if (row.has_exam_request) {
      const requestBadge = document.createElement('span');
      requestBadge.className = 'queue-exam-request-badge';
      requestBadge.textContent = '有申请单';
      study.append(requestBadge);
    }

    const discarded = this.discardedByStudy.get(row.study_uid);
    const status = document.createElement('td');
    const statusBadge = document.createElement('span');
    if (discarded) {
      statusBadge.className = 'queue-discarded-badge';
      statusBadge.textContent = discarded.error_type
        ? `已弃用 · ${discarded.error_type}`
        : '已弃用';
    } else {
      statusBadge.className = 'worklist-report-badge';
      statusBadge.dataset.status = row.report_status;
      statusBadge.textContent = statusLabel(row.report_status);
    }
    status.append(statusBadge);

    const institution = document.createElement('td');
    institution.className = 'queue-institution-cell';
    institution.textContent = text(row.institution_name, '来源未记录');

    const seriesCount = document.createElement('td');
    seriesCount.className = 'queue-count-cell';
    seriesCount.textContent = String(row.series_count);

    const actions = document.createElement('td');
    actions.className = 'queue-action-cell';
    if (!discarded && (row.report_status === 'submitted' || row.report_status === 'under_review')) {
      const review = document.createElement('button');
      review.type = 'button';
      review.className = 'queue-edit-button queue-review-button';
      review.textContent = row.report_status === 'submitted' ? '去审核' : '查看审核';
      review.addEventListener('click', (event) => {
        event.stopPropagation();
        void this.openRow(row);
      });
      actions.append(review);
    }
    if (this.canEditTags()) {
      const edit = document.createElement('button');
      edit.type = 'button';
      edit.className = 'queue-edit-button';
      edit.title = '编辑检查 DICOM 标签';
      edit.setAttribute('aria-label', edit.title);
      edit.innerHTML = '<i data-lucide="edit-3"></i><span>编辑标签</span>';
      edit.addEventListener('click', (event) => {
        event.stopPropagation();
        void this.editStudyTags(row);
      });
      actions.append(edit);
    }
    element.append(patient, date, modality, study, status, institution, seriesCount, actions);
    return element;
  }

  private renderLocalRow(item: LocalLibraryItem): HTMLTableRowElement {
    const element = document.createElement('tr');
    element.tabIndex = 0;
    element.addEventListener('dblclick', (event) => {
      event.preventDefault();
      void this.openLocalEntry(item);
    });
    element.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        void this.openLocalEntry(item);
      }
    });

    const nameCell = document.createElement('td');
    nameCell.className = 'queue-patient-cell';
    const title = document.createElement('strong');
    title.textContent = item.displayName;
    const sub = document.createElement('small');
    sub.textContent = item.paths[0] ?? '';
    nameCell.append(title, sub);

    const formatCell = document.createElement('td');
    formatCell.className = 'queue-local-format-cell';
    const localTag = document.createElement('span');
    localTag.className = 'queue-local-badge';
    localTag.textContent = '本地';
    const formatTag = document.createElement('span');
    formatTag.className = 'queue-local-format-badge';
    formatTag.dataset.format = item.format;
    formatTag.textContent = item.format === 'nifti' ? 'NIfTI' : 'DICOM';
    formatCell.append(localTag, formatTag);

    const modCell = document.createElement('td');
    modCell.textContent = `${item.modality || '--'} · ${item.dimensions || '--'}`;

    const framesCell = document.createElement('td');
    framesCell.className = 'queue-count-cell';
    framesCell.textContent = `${item.frameCount}`;

    const timeCell = document.createElement('td');
    timeCell.textContent = item.lastOpenedAt.slice(0, 16).replace('T', ' ');

    const actions = document.createElement('td');
    actions.className = 'queue-action-cell';
    const openBtn = document.createElement('button');
    openBtn.type = 'button';
    openBtn.className = 'queue-edit-button primary';
    openBtn.innerHTML = '<i data-lucide="folder-open"></i><span>打开</span>';
    openBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      void this.openLocalEntry(item);
    });
    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'queue-edit-button danger';
    removeBtn.title = '从本地列表中移除（不会删除磁盘原文件）';
    removeBtn.innerHTML = '<i data-lucide="trash-2"></i><span>删除</span>';
    removeBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      void this.removeLocalEntry(item);
    });
    actions.append(openBtn, removeBtn);

    element.append(nameCell, formatCell, modCell, framesCell, timeCell, actions);
    return element;
  }

  private updateSortIndicators(): void {
    for (const header of this.root.querySelectorAll<HTMLButtonElement>('[data-queue-sort]')) {
      const active = header.dataset.queueSort === this.sort;
      header.dataset.active = String(active);
      header.closest('th')?.setAttribute(
        'aria-sort',
        active ? (this.order === 'asc' ? 'ascending' : 'descending') : 'none',
      );
      const indicator = header.querySelector<HTMLElement>('.queue-sort-indicator');
      if (indicator) indicator.textContent = active ? (this.order === 'asc' ? '↑' : '↓') : '';
    }
  }

  private async openRow(row: QueueStudyRow): Promise<void> {
    if (this.loading || this.opening) return;
    this.opening = true;
    this.root.setAttribute('aria-busy', 'true');
    this.status.textContent = '正在准备检查...';
    try {
      const series = await listStudySeries(row.study_uid);
      if (!series.length) {
        this.status.textContent = '该检查没有可打开的序列';
        return;
      }
      const target = this.recommendSeries(series) ?? series[0];
      const opened = await this.openStudy(row, target.series_uid, series);
      if (opened) this.close();
      else this.status.textContent = '打开检查失败';
    } catch (error) {
      this.status.textContent = error instanceof Error ? error.message : String(error);
    } finally {
      this.opening = false;
      if (!this.loading) this.root.removeAttribute('aria-busy');
    }
  }
}
