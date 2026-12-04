import {
  cancelRetrievalJob,
  configureRetrievalSource,
  listDevices,
  listRetrievalJobs,
  listRetrievalSources,
  moveRetrievalStudy,
  queryRetrievalSource,
} from '../api';
import type { DicomDevice, RemotePacsStudy, RetrievalJob } from '../types';
import { errorMessage, type AdminTabContext } from './context';
import { defaultRetrievalQueryState, type RetrievalQueryState } from './helpers';

export class RetrievalTab {
  private retrievalSources: DicomDevice[] = [];
  private retrievalResults: RemotePacsStudy[] = [];
  private retrievalJobs: RetrievalJob[] = [];
  private queryState: RetrievalQueryState = defaultRetrievalQueryState();
  /** 与当前 retrievalResults 对应的真实检索源 ID，防止用户切换下拉框或轮询重绘后拉取错源。 */
  private resultsSourceId = '';
  private pollingTimer: number | null = null;
  private jobsContainer: HTMLElement | null = null;

  stopPolling(): void {
    if (this.pollingTimer != null) window.clearTimeout(this.pollingTimer);
    this.pollingTimer = null;
  }

  async render(ctx: AdminTabContext): Promise<void> {
    const generation = ctx.nextRenderGeneration();
    const [devices, sources, jobs] = await Promise.all([
      ctx.getDevices(),
      listRetrievalSources(),
      listRetrievalJobs(),
    ]);
    this.retrievalSources = sources;
    this.retrievalJobs = jobs;
    if (!ctx.isCurrent(generation, 'retrieval')) return;

    if (!this.queryState.sourceId || !sources.some((s) => s.id === this.queryState.sourceId)) {
      this.queryState.sourceId = sources[0]?.id ?? '';
    }

    const fragment = document.createDocumentFragment();
    const intro = document.createElement('p');
    intro.className = 'admin-section-note';
    intro.textContent = '仅管理员可配置已批准的外部 PACS。查询使用 Study Root C-FIND，拉取通过 C-MOVE 回到本机 AE；浏览器不会直连外部地址。';
    fragment.append(intro);

    const form = document.createElement('form');
    form.className = 'retrieval-query-form';
    const sourceSelect = document.createElement('select');
    sourceSelect.required = true;
    sourceSelect.setAttribute('aria-label', '外部 PACS 检索源');
    for (const device of sources) {
      const option = document.createElement('option');
      option.value = device.id;
      option.textContent = `${device.name}（${device.calling_ae_title}）`;
      option.selected = device.id === this.queryState.sourceId;
      sourceSelect.append(option);
    }
    if (!sources.length) {
      const emptyOpt = document.createElement('option');
      emptyOpt.value = '';
      emptyOpt.textContent = '请先在下方启用至少一个检索源';
      sourceSelect.append(emptyOpt);
      sourceSelect.disabled = true;
    }

    const patientInput = document.createElement('input');
    patientInput.placeholder = '患者 ID（可选）';
    patientInput.value = this.queryState.patientId;
    const modalityInput = document.createElement('input');
    modalityInput.placeholder = '模态（如 CT）';
    modalityInput.value = this.queryState.modality;
    const fromInput = document.createElement('input');
    fromInput.type = 'date';
    fromInput.value = this.queryState.studyDateFrom;
    const toInput = document.createElement('input');
    toInput.type = 'date';
    toInput.value = this.queryState.studyDateTo;

    const syncQueryState = () => {
      this.queryState = {
        sourceId: sourceSelect.value,
        patientId: patientInput.value,
        modality: modalityInput.value,
        studyDateFrom: fromInput.value,
        studyDateTo: toInput.value,
      };
    };
    sourceSelect.addEventListener('change', syncQueryState);
    patientInput.addEventListener('input', syncQueryState);
    modalityInput.addEventListener('input', syncQueryState);
    fromInput.addEventListener('change', syncQueryState);
    toInput.addEventListener('change', syncQueryState);

    const submit = document.createElement('button');
    submit.type = 'submit';
    submit.className = 'command-button primary';
    submit.textContent = '查询外部检查';
    submit.disabled = !sources.length;

    const label = (caption: string, input: HTMLElement) => {
      const wrapper = document.createElement('label');
      const title = document.createElement('span');
      title.textContent = caption;
      wrapper.append(title, input);
      return wrapper;
    };
    form.append(
      label('来源', sourceSelect),
      label('患者 ID', patientInput),
      label('模态', modalityInput),
      label('起始日期', fromInput),
      label('结束日期', toInput),
      submit,
    );

    form.addEventListener('submit', (event) => {
      event.preventDefault();
      syncQueryState();
      void this.runQuery(ctx, submit);
    });
    fragment.append(form);

    const resultsContainer = document.createElement('div');
    resultsContainer.className = 'admin-list retrieval-results';
    this.renderResultsInto(ctx, resultsContainer);
    fragment.append(resultsContainer);

    const jobsHeading = document.createElement('h3');
    jobsHeading.className = 'retrieval-jobs-heading';
    jobsHeading.textContent = '拉取任务';
    fragment.append(jobsHeading);

    const jobsContainer = document.createElement('div');
    jobsContainer.id = 'retrieval-jobs-list';
    jobsContainer.className = 'admin-list retrieval-jobs';
    this.jobsContainer = jobsContainer;
    this.renderJobsInto(ctx, jobsContainer);
    fragment.append(jobsContainer);

    const configDetails = document.createElement('details');
    configDetails.className = 'admin-collapsible';
    const summary = document.createElement('summary');
    summary.textContent = `检索源端口与 TLS 配置（已启用 ${sources.length} 台 / 可配置 ${devices.filter((d) => d.status === 'active').length} 台）`;
    configDetails.append(summary);
    configDetails.append(this.buildSourceConfigList(ctx, devices));
    fragment.append(configDetails);

    ctx.body.replaceChildren(fragment);
    this.schedulePolling(ctx);
  }

  private buildSourceConfigList(ctx: AdminTabContext, devices: DicomDevice[]): HTMLElement {
    const sourceList = document.createElement('div');
    sourceList.className = 'admin-list retrieval-source-list';
    const candidates = devices.filter((device) => device.status === 'active');
    if (candidates.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'admin-empty';
      empty.textContent = '暂无已批准设备。请先在「设备接入」批准外部 PACS 设备。';
      sourceList.append(empty);
      return sourceList;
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
      port.type = 'number';
      port.min = '1';
      port.max = '65535';
      port.placeholder = 'DIMSE 端口';
      port.value = device.retrieval_port ? String(device.retrieval_port) : '11112';
      const tls = document.createElement('label');
      tls.className = 'admin-inline-check';
      const tlsInput = document.createElement('input');
      tlsInput.type = 'checkbox';
      tlsInput.checked = device.retrieval_use_tls;
      tls.append(tlsInput, document.createTextNode('TLS'));
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'command-button';
      toggle.textContent = device.is_retrieval_source ? '停用检索' : '启用检索';
      toggle.addEventListener('click', () => {
        if (device.is_retrieval_source && !window.confirm(`确认停用「${device.name}」的外部检索源？`)) {
          return;
        }
        void (async () => {
          try {
            await configureRetrievalSource(device.id, {
              enabled: !device.is_retrieval_source,
              port: Number(port.value) || null,
              use_tls: tlsInput.checked,
            });
            ctx.showSuccess(`${device.name} 检索源配置已更新`);
            ctx.setDevices(await listDevices());
            await this.render(ctx);
          } catch (error) {
            ctx.showError(errorMessage(error));
          }
        })();
      });
      controls.append(port, tls, toggle);
      row.append(info, controls);
      sourceList.append(row);
    }
    return sourceList;
  }

  private async runQuery(ctx: AdminTabContext, submitBtn: HTMLButtonElement): Promise<void> {
    if (!this.queryState.sourceId) {
      ctx.showError('请先配置并选择一个检索源');
      return;
    }
    submitBtn.disabled = true;
    ctx.clearError();
    try {
      const targetSourceId = this.queryState.sourceId;
      this.retrievalResults = await queryRetrievalSource(targetSourceId, {
        patient_id: this.queryState.patientId.trim() || undefined,
        modality: this.queryState.modality.trim() || undefined,
        study_date_from: this.queryState.studyDateFrom || undefined,
        study_date_to: this.queryState.studyDateTo || undefined,
      });
      this.resultsSourceId = targetSourceId;
      const resultsEl = ctx.body.querySelector<HTMLElement>('.retrieval-results');
      if (resultsEl) {
        this.renderResultsInto(ctx, resultsEl);
      } else {
        await this.render(ctx);
      }
    } catch (error) {
      ctx.showError(errorMessage(error));
    } finally {
      submitBtn.disabled = false;
    }
  }

  private renderResultsInto(ctx: AdminTabContext, list: HTMLElement): void {
    list.replaceChildren();
    if (this.retrievalResults.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'admin-empty';
      empty.textContent = '填写条件并查询，结果将在此显示。';
      list.append(empty);
      return;
    }
    const targetSourceId = this.resultsSourceId || this.queryState.sourceId;
    const sourceName = this.retrievalSources.find((s) => s.id === targetSourceId)?.name;
    if (sourceName) {
      const caption = document.createElement('div');
      caption.className = 'admin-results-caption';
      caption.textContent = `当前结果来自「${sourceName}」，共 ${this.retrievalResults.length} 条检查`;
      list.append(caption);
    }
    for (const study of this.retrievalResults) {
      const row = document.createElement('div');
      row.className = 'admin-row';
      const info = document.createElement('div');
      info.className = 'admin-row-info';
      const title = document.createElement('strong');
      title.textContent = study.patient_name || study.patient_id || '未命名患者';
      const meta = document.createElement('span');
      meta.textContent = [study.study_date, study.accession_number, study.modalities, study.description]
        .filter(Boolean)
        .join(' · ');
      const uid = document.createElement('code');
      uid.textContent = study.study_instance_uid;
      info.append(title, meta, uid);

      const pull = document.createElement('button');
      pull.type = 'button';
      pull.className = 'command-button primary';
      pull.textContent = '拉取入库';
      pull.addEventListener('click', () => void (async () => {
        pull.disabled = true;
        try {
          await moveRetrievalStudy(targetSourceId, study.study_instance_uid);
          ctx.showSuccess('C-MOVE 拉取任务已创建，可在下方查看进度或取消');
          await this.refreshJobsOnly(ctx);
        } catch (error) {
          ctx.showError(errorMessage(error));
        } finally {
          pull.disabled = false;
        }
      })());
      row.append(info, pull);
      list.append(row);
    }
  }

  private renderJobsInto(ctx: AdminTabContext, list: HTMLElement): void {
    list.replaceChildren();
    if (this.retrievalJobs.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'admin-empty';
      empty.textContent = '暂无拉取任务。';
      list.append(empty);
      return;
    }
    const statusLabels: Record<RetrievalJob['status'], string> = {
      queued: '排队中',
      running: '拉取中',
      succeeded: '已完成',
      failed: '失败',
      cancelled: '已取消',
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
            ctx.showSuccess('已发送取消请求');
            await this.refreshJobsOnly(ctx);
          } catch (error) {
            ctx.showError(errorMessage(error));
            cancel.disabled = false;
          }
        })());
        actions.append(cancel);
      }
      row.append(info, actions);
      list.append(row);
    }
  }

  private async refreshJobsOnly(ctx: AdminTabContext): Promise<void> {
    try {
      this.retrievalJobs = await listRetrievalJobs();
      if (this.jobsContainer && this.jobsContainer.isConnected) {
        this.renderJobsInto(ctx, this.jobsContainer);
      }
    } catch (error) {
      console.warn('轮询拉取任务失败', error);
    } finally {
      this.schedulePolling(ctx);
    }
  }

  private schedulePolling(ctx: AdminTabContext): void {
    this.stopPolling();
    const active = this.retrievalJobs.some((job) => job.status === 'queued' || job.status === 'running');
    if (!active || !this.jobsContainer?.isConnected) return;
    this.pollingTimer = window.setTimeout(() => {
      this.pollingTimer = null;
      if (this.jobsContainer?.isConnected) {
        void this.refreshJobsOnly(ctx);
      }
    }, 1_500);
  }
}
