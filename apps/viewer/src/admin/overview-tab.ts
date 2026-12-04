import { getAdminOverview, listSeriesSources } from '../api';
import type { AdminOverviewResponse } from '../types';
import type { AdminTab, AdminTabContext } from './context';
import { formatBytes } from './helpers';

export async function renderOverviewTab(ctx: AdminTabContext): Promise<void> {
  const generation = ctx.nextRenderGeneration();
  let overview: AdminOverviewResponse | null = null;
  try {
    overview = await getAdminOverview();
  } catch {
    overview = null;
  }

  let devices = [] as Awaited<ReturnType<AdminTabContext['getDevices']>>;
  let users = [] as Awaited<ReturnType<AdminTabContext['getUsers']>>;
  let resets = [] as Awaited<ReturnType<AdminTabContext['getPasswordResetRequests']>>;
  if (!overview) {
    [devices, users, resets] = await Promise.all([
      ctx.getDevices(),
      ctx.getUsers(),
      ctx.getPasswordResetRequests(),
    ]);
  }
  if (!ctx.isCurrent(generation, 'overview')) return;

  const counts = overview?.counts ?? {
    pending_devices: devices.filter((d) => d.status === 'pending').length,
    active_devices: devices.filter((d) => d.status === 'active').length,
    disabled_devices: devices.filter((d) => d.status === 'disabled').length,
    retrieval_sources: devices.filter((d) => d.is_retrieval_source && d.status === 'active').length,
    total_users: users.length,
    active_users: users.filter((u) => u.is_active).length,
    pending_password_resets: resets.length,
    unattributed_series: 0,
    today_studies: 0,
    pending_routes: 0,
    online_routes: 0,
    dead_letter_deliveries: 0,
    failed_retrieval_jobs: 0,
    failed_transform_jobs: 0,
    pending_purge_requests: 0,
  };

  const fragment = document.createDocumentFragment();
  const metrics = document.createElement('div');
  metrics.className = 'admin-overview-metrics';

  const addMetric = (label: string, value: string, tone: string, tab: AdminTab, subTab?: string) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `admin-metric admin-metric-${tone}`;
    button.innerHTML = `<span>${label}</span><strong>${value}</strong><small>查看详情 <span aria-hidden="true">→</span></small>`;
    button.addEventListener('click', () => ctx.selectTab(tab, subTab));
    metrics.append(button);
  };

  addMetric('待处理设备', String(counts.pending_devices), counts.pending_devices ? 'warning' : 'neutral', 'devices');
  addMetric('已启用设备', String(counts.active_devices), 'success', 'devices');
  addMetric('今日入库检查', String(counts.today_studies), 'info', 'lifecycle');
  addMetric('待审密码申请', String(counts.pending_password_resets), counts.pending_password_resets ? 'warning' : 'neutral', 'password-resets');
  fragment.append(metrics);

  const healthStrip = document.createElement('section');
  healthStrip.className = 'admin-overview-health';
  const diskBox = document.createElement('div');
  diskBox.className = 'admin-overview-panel';
  const usedPct = overview?.storage_used_percent;
  const pctText = usedPct == null ? '未接入存储卷' : `${usedPct.toFixed(1)}%`;
  const diskTone = usedPct != null && usedPct >= 85 ? 'danger' : usedPct != null && usedPct >= 70 ? 'warning' : 'success';
  const diskDetail = overview?.storage_total_bytes != null && overview?.storage_available_bytes != null
    ? `可用 ${formatBytes(overview.storage_available_bytes)} / 总容量 ${formatBytes(overview.storage_total_bytes)}`
    : '本地或独立存储卷容量由服务端实时统计';
  diskBox.innerHTML = `
    <div class="admin-panel-heading">
      <div><span class="admin-eyebrow">存储与节点健康</span><h3>存储水位与本机 DIMSE</h3></div>
      <span class="admin-status" data-status="${diskTone === 'danger' ? 'disabled' : diskTone === 'warning' ? 'pending' : 'active'}">${pctText}</span>
    </div>
    <div class="admin-disk-bar" role="progressbar" aria-valuenow="${Math.round(usedPct ?? 0)}" aria-valuemin="0" aria-valuemax="100">
      <div class="admin-disk-bar-fill admin-disk-bar-${diskTone}" style="width:${Math.min(100, Math.max(0, usedPct ?? 0)).toFixed(1)}%"></div>
    </div>
    <p class="admin-overview-copy">${diskDetail}</p>
    <p class="admin-overview-copy">${
      overview?.local_node
        ? `本机 DICOM 节点：<strong>${overview.local_node.ae_title}</strong> · 监听 ${overview.local_node.listen_host}:${overview.local_node.listen_port} · 在线出站站点 ${counts.online_routes} 个`
        : `检索源 ${counts.retrieval_sources} 台 · 在线出站站点 ${counts.online_routes} 个`
    }</p>
  `;

  const failureBox = document.createElement('div');
  failureBox.className = 'admin-overview-panel';
  failureBox.innerHTML = '<div class="admin-panel-heading"><div><span class="admin-eyebrow">异常队列监控</span><h3>失败与待处置任务</h3></div></div>';
  const failureGrid = document.createElement('div');
  failureGrid.className = 'admin-failure-cards';
  const addFailureCard = (label: string, count: number, tab: AdminTab, subTab?: string) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `admin-failure-card${count > 0 ? ' has-alert' : ''}`;
    btn.innerHTML = `<span>${label}</span><strong>${count}</strong>`;
    btn.addEventListener('click', () => ctx.selectTab(tab, subTab));
    failureGrid.append(btn);
  };
  addFailureCard('路由死信投递', counts.dead_letter_deliveries, 'routes', 'deliveries');
  addFailureCard('外部拉取失败', counts.failed_retrieval_jobs, 'retrieval');
  addFailureCard('标签转换失败', counts.failed_transform_jobs, 'transform-tasks');
  addFailureCard('待批物理清除', counts.pending_purge_requests, 'lifecycle');
  failureBox.append(failureGrid);
  healthStrip.append(diskBox, failureBox);
  fragment.append(healthStrip);

  const grid = document.createElement('div');
  grid.className = 'admin-overview-grid';
  const attention = document.createElement('section');
  attention.className = 'admin-overview-panel';
  attention.innerHTML = '<div class="admin-panel-heading"><div><span class="admin-eyebrow">需要关注</span><h3>待办事项</h3></div></div>';
  const list = document.createElement('div');
  list.className = 'admin-overview-list';

  const todos: Array<[string, string, AdminTab, string?]> = [];
  if (counts.pending_devices > 0) {
    todos.push([`${counts.pending_devices} 台设备等待批准`, '核对 AE Title 与来源 IP 后才可接收影像', 'devices', 'registry']);
  }
  if (counts.pending_password_resets > 0) {
    todos.push([`${counts.pending_password_resets} 个密码重置申请`, '线下核实员工身份后批准生效', 'password-resets']);
  }
  if (counts.pending_routes > 0) {
    todos.push([`${counts.pending_routes} 个出站路由待批准`, '批准后才允许连通检查与临床分享', 'routes', 'destinations']);
  }
  if (counts.pending_purge_requests > 0) {
    todos.push([`${counts.pending_purge_requests} 个物理清除待审批`, '确认患者信息并设置宽限期', 'lifecycle']);
  }
  if (counts.unattributed_series > 0) {
    todos.push([`${counts.unattributed_series} 条序列来源异常`, '复核历史未归属或来源冲突序列', 'sources']);
  }

  const empty = document.createElement('p');
  empty.className = 'admin-empty';
  empty.textContent = '当前没有待处理事项。';
  if (!todos.length) list.append(empty);

  for (const [title, detail, tab, subTab] of todos) {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'admin-overview-item';
    item.innerHTML = `<span class="admin-overview-dot"></span><span><strong>${title}</strong><small>${detail}</small></span><span aria-hidden="true">→</span>`;
    item.addEventListener('click', () => ctx.selectTab(tab, subTab));
    list.append(item);
  }
  attention.append(list);

  const map = document.createElement('section');
  map.className = 'admin-overview-panel';
  map.innerHTML = '<div class="admin-panel-heading"><div><span class="admin-eyebrow">常用入口</span><h3>医院 PACS 核心治理</h3></div></div><p class="admin-overview-copy">入站设备经批准后成为影像归属与用户授权主体；外部检索源复用已批准设备；出站路由独立管理自动规则与失败重放。</p>';
  const links = document.createElement('div');
  links.className = 'admin-overview-links';
  for (const [label, tab, subTab] of [
    ['设备台账', 'devices', 'registry'],
    ['观测对端采纳', 'devices', 'peers'],
    ['外部 PACS 检索', 'retrieval'],
    ['出站路由与规则', 'routes', 'rules'],
    ['批量用户授权', 'grants'],
    ['全院审计日志', 'audit-logs'],
  ] as Array<[string, AdminTab, string?]>) {
    const link = document.createElement('button');
    link.type = 'button';
    link.className = 'admin-overview-link';
    link.textContent = label;
    link.addEventListener('click', () => ctx.selectTab(tab, subTab));
    links.append(link);
  }
  map.append(links);
  grid.append(attention, map);
  fragment.append(grid);

  const footer = document.createElement('div');
  footer.className = 'admin-overview-footer';
  footer.innerHTML = `<span>账号总数 <strong>${counts.total_users}</strong></span><span>已启用账号 <strong>${counts.active_users}</strong></span><span>已禁用设备 <strong>${counts.disabled_devices}</strong></span>`;
  fragment.append(footer);
  ctx.body.replaceChildren(fragment);

  if (!overview) {
    void appendFallbackSourceTodo(ctx, list, empty, generation);
  }
}

async function appendFallbackSourceTodo(
  ctx: AdminTabContext,
  list: HTMLElement,
  empty: HTMLElement,
  generation: number,
): Promise<void> {
  try {
    const hasIssues = (await listSeriesSources(true, 1, 0)).length > 0;
    if (!hasIssues || !ctx.isCurrent(generation, 'overview')) return;
    empty.remove();
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'admin-overview-item';
    item.innerHTML = '<span class="admin-overview-dot"></span><span><strong>检测到来源异常</strong><small>复核历史未归属或来源冲突的序列</small></span><span aria-hidden="true">→</span>';
    item.addEventListener('click', () => ctx.selectTab('sources'));
    list.append(item);
  } catch (error) {
    console.warn('来源异常检查失败', error);
  }
}
