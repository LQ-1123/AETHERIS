import { listStudyQc, updateStudyQc } from './api';
import type { StudyQcQueueRow, StudyQcStatus } from './types';

function required<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`缺少元素 #${id}`);
  return element as T;
}

const LABELS: Record<string, string> = {
  received: '已接收（未建质控记录）',
  qc_pending: '待质控',
  qc_passed: '质控通过',
  qc_failed: '质控失败',
  waiting_resend: '等待补传',
  needs_manual_review: '需人工处理',
};

/** 独立技师质控页：不把质控操作塞进 Viewer 影像工具区。 */
export class QcWindow {
  private rows: StudyQcQueueRow[] = [];
  private busy = false;
  private readonly root = required<HTMLElement>('qc-window-root');
  private readonly body = required<HTMLElement>('qc-body');
  private readonly status = required<HTMLElement>('qc-status');
  private readonly filter = required<HTMLSelectElement>('qc-filter');

  constructor() {
    required<HTMLButtonElement>('qc-refresh').addEventListener('click', () => void this.refresh());
    required<HTMLButtonElement>('qc-close').addEventListener('click', () => window.close());
    this.filter.addEventListener('change', () => void this.refresh());
  }

  async init(): Promise<void> {
    this.root.hidden = false;
    await this.refresh();
  }

  private async refresh(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.status.textContent = '正在加载质控队列…';
    try {
      this.rows = await listStudyQc(this.filter.value || null);
      this.render();
      this.status.textContent = `共 ${this.rows.length} 项`;
    } catch (error) {
      this.status.textContent = `加载失败：${error instanceof Error ? error.message : String(error)}`;
    } finally {
      this.busy = false;
    }
  }

  private render(): void {
    this.body.replaceChildren();
    for (const row of this.rows) {
      const tr = document.createElement('tr');
      const values: Array<[string, string]> = [
        ['患者', `${row.patient_name ?? '--'} · ${row.patient_id}`],
        ['Study UID', row.study_uid],
        ['模态', row.modalities.join('/') || '--'],
        ['序列/实例', `${row.series_count} / ${row.instance_count}`],
        ['状态', LABELS[row.status] ?? row.status],
        ['异常与备注', row.error_type ? `${row.error_type}${row.comment ? `：${row.comment}` : ''}` : (row.comment ?? '--')],
        ['处理人', row.checked_by_name ?? '--'],
      ];
      for (const [label, value] of values) {
        const td = document.createElement('td');
        td.dataset.label = label;
        td.textContent = value;
        tr.append(td);
      }
      const actions = document.createElement('td');
      actions.dataset.label = '操作';
      actions.className = 'qc-actions';
      for (const [label, next] of this.actionsFor(row.status)) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'command-button';
        button.textContent = label;
        button.addEventListener('click', () => void this.change(row, next));
        actions.append(button);
      }
      tr.append(actions);
      this.body.append(tr);
    }
  }

  private actionsFor(status: StudyQcStatus): Array<[string, StudyQcStatus]> {
    if (status === 'received') return [['开始质控', 'qc_pending']];
    if (status === 'qc_pending') return [['通过', 'qc_passed'], ['失败', 'qc_failed'], ['转人工', 'needs_manual_review']];
    if (status === 'qc_failed') return [['要求补传', 'waiting_resend'], ['转人工', 'needs_manual_review']];
    if (status === 'waiting_resend') return [['收到补传', 'qc_pending'], ['转人工', 'needs_manual_review']];
    if (status === 'needs_manual_review') return [['重新质控', 'qc_pending'], ['通过', 'qc_passed'], ['失败', 'qc_failed']];
    return [];
  }

  private async change(row: StudyQcQueueRow, next: StudyQcStatus): Promise<void> {
    let errorType: string | null = null;
    let comment: string | null = null;
    if (next === 'qc_failed' || next === 'waiting_resend' || next === 'needs_manual_review') {
      errorType = window.prompt('异常类型（必填）', row.error_type ?? '')?.trim() || null;
      comment = window.prompt('处理备注（必填）', row.comment ?? '')?.trim() || null;
      if (!errorType || !comment) return;
    } else if (next === 'qc_pending' && row.status === 'qc_passed') {
      comment = window.prompt('重新质控原因（必填）')?.trim() || null;
      if (!comment) return;
    }
    try {
      await updateStudyQc(row.study_uid, row.revision, next, errorType, comment);
      await this.refresh();
    } catch (error) {
      this.status.textContent = `操作失败：${error instanceof Error ? error.message : String(error)}`;
      await this.refresh();
    }
  }
}
