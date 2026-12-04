import { workloadReport } from '../api';
import type { WorkloadRow } from '../types';
import { errorMessage, renderLoading, type AdminTabContext } from './context';
import { exportCsv, localDate } from './helpers';

let workloadFrom = '';
let workloadTo = '';
let workloadRows: WorkloadRow[] = [];

export async function renderWorkloadTab(ctx: AdminTabContext): Promise<void> {
  const generation = ctx.nextRenderGeneration();
  const today = new Date();
  if (!workloadTo) workloadTo = localDate(today);
  if (!workloadFrom) {
    const monthStart = new Date(today.getFullYear(), today.getMonth(), 1);
    workloadFrom = localDate(monthStart);
  }
  renderLoading(ctx.body, '正在统计人员工作量...');
  const rows = await workloadReport(workloadFrom, workloadTo);
  if (!ctx.isCurrent(generation, 'workload')) return;
  workloadRows = rows;

  const fragment = document.createDocumentFragment();
  const filters = document.createElement('form');
  filters.className = 'admin-workload-filters';
  const fromInput = document.createElement('input');
  fromInput.type = 'date';
  fromInput.value = workloadFrom;
  fromInput.required = true;
  const toInput = document.createElement('input');
  toInput.type = 'date';
  toInput.value = workloadTo;
  toInput.required = true;
  const refresh = document.createElement('button');
  refresh.type = 'submit';
  refresh.className = 'command-button primary';
  refresh.textContent = '统计工作量';
  const exportBtn = document.createElement('button');
  exportBtn.type = 'button';
  exportBtn.className = 'command-button';
  exportBtn.textContent = '导出 CSV';
  exportBtn.addEventListener('click', () => {
    exportCsv(
      `工作量-${workloadFrom}-${workloadTo}.csv`,
      ['姓名', '用户名', '角色', '草稿', '待审核', '审核中', '已签发状态', '签发版本', '审核', '退回/修改', '申请单'],
      workloadRows.map((row) => [
        row.display_name || row.username,
        row.username,
        row.role === 'radiologist' ? '放射科医师' : '技师',
        row.draft_reports,
        row.submitted_reports,
        row.under_review_reports,
        row.signed_status_reports,
        row.signed_reports,
        row.reviews_completed,
        row.reviewer_modifications,
        row.exam_requests_created,
      ]),
    );
  });
  filters.append(fromInput, toInput, refresh, exportBtn);
  filters.addEventListener('submit', (event) => {
    event.preventDefault();
    workloadFrom = fromInput.value;
    workloadTo = toInput.value;
    void renderWorkloadTab(ctx).catch((error) => ctx.showError(errorMessage(error)));
  });
  fragment.append(filters);

  const summary = document.createElement('p');
  summary.className = 'admin-workload-summary';
  summary.textContent = `${workloadFrom} 至 ${workloadTo} · ${rows.length} 名员工`;
  fragment.append(summary);

  if (rows.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'empty-hint';
    empty.textContent = '当前机构没有医生或技师账号。';
    fragment.append(empty);
  } else {
    const tableWrap = document.createElement('div');
    tableWrap.className = 'admin-workload-table-wrap';
    const table = document.createElement('table');
    table.className = 'admin-workload-table';
    table.innerHTML = `
      <thead>
        <tr>
          <th>人员</th>
          <th>角色</th>
          <th>草稿</th>
          <th>待审核</th>
          <th>审核中</th>
          <th title="当前仍处于 signed 状态的报告份数">已签发状态</th>
          <th title="历史累计签发版本次数（含二次修订签发）">签发版本</th>
          <th>审核</th>
          <th>退回/修改</th>
          <th>申请单</th>
        </tr>
      </thead>
    `;
    const tbody = document.createElement('tbody');
    for (const row of rows) {
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td><span>${row.display_name || row.username}</span> <span class="admin-table-sub">@${row.username}</span></td>
        <td>${row.role === 'radiologist' ? '放射科医师' : '技师'}</td>
        <td>${row.draft_reports}</td>
        <td>${row.submitted_reports}</td>
        <td>${row.under_review_reports}</td>
        <td>${row.signed_status_reports}</td>
        <td>${row.signed_reports}</td>
        <td>${row.reviews_completed}</td>
        <td>${row.reviewer_modifications}</td>
        <td>${row.exam_requests_created}</td>
      `;
      tbody.append(tr);
    }
    table.append(tbody);
    tableWrap.append(table);
    fragment.append(tableWrap);
  }

  ctx.body.replaceChildren(fragment);
}
