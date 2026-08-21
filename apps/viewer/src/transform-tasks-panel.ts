import { listTransformJobs } from './api';
import type { TransformJob } from './types';

export class TransformTasksPanel {
  private timer: number | null = null;
  private active = false;

  constructor(private readonly reportError: (message: string) => void) {}

  async activate(): Promise<void> {
    this.active = true;
    await this.refresh();
  }

  deactivate(): void {
    this.active = false;
    this.stopPolling();
  }

  async refresh(): Promise<void> {
    this.stopPolling();
    const status = element<HTMLElement>('transform-tasks-status');
    status.textContent = '正在刷新';
    try {
      const jobs = await listTransformJobs();
      this.render(jobs);
      status.textContent = `${jobs.length} 项`;
      if (this.active && jobs.some((job) => job.status === 'queued' || job.status === 'running')) {
        this.timer = window.setTimeout(() => void this.refresh(), 1_500);
      }
    } catch (error) {
      const value = message(error);
      status.textContent = value;
      this.reportError(value);
    }
  }

  private stopPolling(): void {
    if (this.timer === null) return;
    window.clearTimeout(this.timer);
    this.timer = null;
  }

  private render(jobs: TransformJob[]): void {
    const container = element<HTMLElement>('transform-task-list');
    container.replaceChildren();
    if (!jobs.length) {
      const empty = document.createElement('p');
      empty.className = 'admin-empty';
      empty.textContent = '没有 DICOM 转换任务';
      container.append(empty);
      return;
    }
    for (const job of jobs) {
      const row = document.createElement('section');
      row.className = 'transform-task-row';
      row.dataset.status = job.status;
      const mode = document.createElement('strong');
      mode.textContent = job.mode === 'clinical_correction' ? '临床修订' : '版本回滚';
      const detail = document.createElement('div');
      detail.className = 'transform-task-detail';
      const reason = document.createElement('span');
      reason.textContent = job.reason;
      const time = document.createElement('small');
      time.textContent = new Date(job.created_at).toLocaleString('zh-CN');
      detail.append(reason, time);
      if (job.error_message) {
        const failure = document.createElement('small');
        failure.textContent = job.error_message;
        detail.append(failure);
      }
      const state = document.createElement('div');
      state.className = 'transform-task-state';
      const stateLabel = document.createElement('span');
      stateLabel.textContent = transformStatusLabel(job.status);
      const progress = document.createElement('progress');
      progress.max = Math.max(1, job.progress_total);
      progress.value = Math.min(job.progress_completed, progress.max);
      state.append(stateLabel, progress);
      row.append(mode, detail, state);
      container.append(row);
    }
  }
}

function transformStatusLabel(status: TransformJob['status']): string {
  return {
    previewed: '等待确认',
    queued: '等待处理',
    running: '处理中',
    succeeded: '已完成',
    failed: '失败',
    blocked: '已阻止',
    expired: '已过期',
  }[status];
}

function element<T extends HTMLElement = HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) throw new Error(`缺少元素 #${id}`);
  return found as T;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
