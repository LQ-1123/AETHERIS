import { listAuditLogs } from '../api';
import type { AuditLogEntry, AuditLogFilter } from '../types';
import {
  actionButton,
  errorMessage,
  renderLoading,
  type AdminTabContext,
} from './context';
import { AUDIT_ACTION_LABELS, exportCsv, formatAuditAction, formatDateTime } from './helpers';

interface AuditUiState extends AuditLogFilter {
  limit: number;
  offset: number;
}

const uiState: AuditUiState = {
  username: '',
  action: '',
  outcome: '',
  patient_id: '',
  date_from: '',
  date_to: '',
  limit: 30,
  offset: 0,
};

function outcomeLabel(outcome: string): { label: string; status: string } {
  switch (outcome) {
    case 'success':
      return { label: '成功', status: 'active' };
    case 'denied':
      return { label: '拒绝', status: 'pending' };
    case 'failure':
      return { label: '失败', status: 'disabled' };
    default:
      return { label: outcome, status: 'pending' };
  }
}

export async function renderAuditLogsTab(ctx: AdminTabContext): Promise<void> {
  const generation = ctx.nextRenderGeneration();
  renderLoading(ctx.body, '正在加载全院合规审计日志...');

  let items: AuditLogEntry[] = [];
  let total = 0;
  try {
    const page = await listAuditLogs({
      username: uiState.username?.trim() || undefined,
      action: uiState.action || undefined,
      outcome: uiState.outcome || undefined,
      patient_id: uiState.patient_id?.trim() || undefined,
      date_from: uiState.date_from || undefined,
      date_to: uiState.date_to || undefined,
      limit: uiState.limit,
      offset: uiState.offset,
    });
    items = page.items;
    total = page.total;
  } catch (error) {
    if (!ctx.isCurrent(generation, 'audit-logs')) return;
    ctx.showError(errorMessage(error));
  }
  if (!ctx.isCurrent(generation, 'audit-logs')) return;

  const fragment = document.createDocumentFragment();
  const filters = document.createElement('form');
  filters.className = 'admin-audit-filters';

  const usernameInput = document.createElement('input');
  usernameInput.type = 'search';
  usernameInput.placeholder = '操作账号（如 doctor.zhang）';
  usernameInput.value = uiState.username ?? '';

  const actionSelect = document.createElement('select');
  actionSelect.innerHTML = `<option value="">全部动作</option>${Object.entries(AUDIT_ACTION_LABELS)
    .map(([key, label]) => `<option value="${key}">${label}</option>`)
    .join('')}`;
  actionSelect.value = uiState.action ?? '';

  const outcomeSelect = document.createElement('select');
  outcomeSelect.innerHTML = `
    <option value="">全部结果</option>
    <option value="success">成功</option>
    <option value="failure">失败</option>
    <option value="denied">拒绝</option>
  `;
  outcomeSelect.value = uiState.outcome ?? '';

  const patientInput = document.createElement('input');
  patientInput.type = 'search';
  patientInput.placeholder = '患者 ID';
  patientInput.value = uiState.patient_id ?? '';

  const fromInput = document.createElement('input');
  fromInput.type = 'date';
  fromInput.value = uiState.date_from ?? '';

  const toInput = document.createElement('input');
  toInput.type = 'date';
  toInput.value = uiState.date_to ?? '';

  const searchBtn = document.createElement('button');
  searchBtn.type = 'submit';
  searchBtn.className = 'command-button primary';
  searchBtn.textContent = '查询日志';

  const exportBtn = actionButton('导出当前页 CSV', () => {
    exportCsv(
      `aetheris-audit-logs-${new Date().toISOString().slice(0, 10)}.csv`,
      ['时间', '操作账号', '动作', '结果', '患者ID', 'Study UID', '客户端IP', '详情JSON'],
      items.map((row) => [
        formatDateTime(row.occurred_at),
        row.username ?? '',
        formatAuditAction(row.action),
        outcomeLabel(row.outcome).label,
        row.patient_id ?? '',
        row.study_instance_uid ?? '',
        row.client_ip ?? '',
        JSON.stringify(row.detail ?? {}),
      ]),
    );
  });
  exportBtn.disabled = items.length === 0;

  filters.append(
    usernameInput,
    actionSelect,
    outcomeSelect,
    patientInput,
    fromInput,
    toInput,
    searchBtn,
    exportBtn,
  );
  filters.addEventListener('submit', (event) => {
    event.preventDefault();
    uiState.username = usernameInput.value;
    uiState.action = actionSelect.value;
    uiState.outcome = outcomeSelect.value;
    uiState.patient_id = patientInput.value;
    uiState.date_from = fromInput.value;
    uiState.date_to = toInput.value;
    uiState.offset = 0;
    void renderAuditLogsTab(ctx);
  });
  fragment.append(filters);

  const summaryBar = document.createElement('div');
  summaryBar.className = 'admin-toolbar';
  const countSpan = document.createElement('span');
  countSpan.className = 'admin-toolbar-note';
  const pageNum = Math.floor(uiState.offset / uiState.limit) + 1;
  const totalPages = Math.max(1, Math.ceil(total / uiState.limit));
  countSpan.textContent = `共 ${total} 条审计记录 · 第 ${pageNum} / ${totalPages} 页`;
  const pager = document.createElement('div');
  pager.className = 'admin-inline-actions';
  const prev = actionButton('上一页', () => {
    uiState.offset = Math.max(0, uiState.offset - uiState.limit);
    void renderAuditLogsTab(ctx);
  });
  prev.disabled = uiState.offset === 0;
  const next = actionButton('下一页', () => {
    uiState.offset += uiState.limit;
    void renderAuditLogsTab(ctx);
  });
  next.disabled = uiState.offset + items.length >= total;
  pager.append(prev, next);
  summaryBar.append(countSpan, pager);
  fragment.append(summaryBar);

  if (items.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'empty-hint';
    empty.textContent = '当前筛选条件下没有审计记录。';
    fragment.append(empty);
  } else {
    const tableWrap = document.createElement('div');
    tableWrap.className = 'admin-table-wrap';
    const table = document.createElement('table');
    table.className = 'admin-workload-table admin-audit-table';
    table.innerHTML = `
      <thead>
        <tr>
          <th>时间</th>
          <th>操作人</th>
          <th>动作</th>
          <th>结果</th>
          <th>目标对象</th>
          <th>IP / 详情</th>
        </tr>
      </thead>
    `;
    const tbody = document.createElement('tbody');
    for (const row of items) {
      const tr = document.createElement('tr');
      const outcome = outcomeLabel(row.outcome);
      const target = [row.patient_id ? `患者 ${row.patient_id}` : '', row.study_instance_uid ?? '']
        .filter(Boolean)
        .join(' · ') || '--';

      const detailCell = document.createElement('td');
      const detailSummary = document.createElement('details');
      detailSummary.className = 'admin-audit-detail';
      const summaryEl = document.createElement('summary');
      summaryEl.textContent = row.client_ip ? `${row.client_ip} · 查看详情` : '查看详情';
      const pre = document.createElement('pre');
      pre.textContent = JSON.stringify(row.detail ?? {}, null, 2);
      detailSummary.append(summaryEl, pre);
      detailCell.append(detailSummary);

      tr.innerHTML = `
        <td>${formatDateTime(row.occurred_at)}</td>
        <td>${row.username || 'system'}</td>
        <td>${formatAuditAction(row.action)}</td>
        <td><span class="admin-status" data-status="${outcome.status}">${outcome.label}</span></td>
        <td class="admin-audit-target" title="${target}">${target}</td>
      `;
      tr.append(detailCell);
      tbody.append(tr);
    }
    table.append(tbody);
    tableWrap.append(table);
    fragment.append(tableWrap);
  }

  ctx.body.replaceChildren(fragment);
}
