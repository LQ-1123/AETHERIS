import {
  approveDevice,
  listAuditLog,
  listDevices,
  listSeriesSources,
  listUserDeviceGrants,
  listUserPermissionGrants,
  listUsers,
  listWorkload,
  registerDevice,
  replaceUserDeviceGrants,
  resolveSeriesSource,
  setDeviceStatus,
  setUserPermissionGrant,
} from './api';
import type { AuditLogEntry, AuditLogFilters, WorkloadFilters, WorkloadSummary } from './api';
import type { AdminUser, DicomDevice, SeriesSourceEntry } from './types';

function element<T extends HTMLElement = HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) throw new Error(`缺少元素 #${id}`);
  return found as T;
}

type AdminTab = 'devices' | 'sources' | 'grants' | 'audit' | 'workload';

/** 审计动作 → 中文标签（与后端 Action::as_str 对应；未列出的原样显示）。 */
const AUDIT_ACTION_LABELS: Record<string, string> = {
  login: '登录',
  logout: '登出',
  token_refresh: '令牌刷新',
  password_change: '修改密码',
  user_created: '创建账号',
  user_modified: '修改账号',
  user_deactivated: '停用账号',
  query_images: '查询影像',
  retrieve_images: '取回影像',
  export_images: '导出影像',
  store_images: '上传影像',
  delete_images: '删除影像',
  view_audit_log: '查看审计',
  annotation_created: '新建标注',
  annotation_updated: '修改标注',
  annotation_deleted: '删除标注',
  device_approved: '设备批准',
  device_registered: '设备注册',
  device_grant_changed: '设备授权变更',
  work_item_claimed: '领取工作项',
  work_item_assigned: '分配工作项',
  report_drafted: '报告起草',
  report_signed: '报告签发',
  report_amendment_started: '报告修订',
  report_submitted: '报告提交审核',
  report_review_started: '审核开始',
  report_approved: '审核通过',
  report_rejected: '审核退回',
  permission_grant_changed: '权限授权变更',
  segmentation_created: '创建分割',
  segmentation_deleted: '删除分割',
  segmentation_tags_updated: '分割标签更新',
  segmentation_mask_updated: '分割掩码更新',
};

const AUDIT_OUTCOME_LABELS: Record<string, string> = {
  success: '成功',
  failure: '失败',
  denied: '拒绝',
};

const SOURCE_STATUS_LABELS: Record<string, string> = {
  legacy_unattributed: '历史未归属',
  needs_review: '待复核',
  trusted: '已归属',
};

/**
 * 管理员控制台：设备注册/批准、未归属序列来源归属、用户设备授权。
 * 仅 admin 可见（入口按钮由 app.ts 按角色控制显隐）。
 */
export class AdminConsole {
  private readonly dialog = element<HTMLDialogElement>('admin-console-dialog');
  private readonly error = element<HTMLElement>('admin-console-error');
  private readonly body = element<HTMLElement>('admin-console-body');

  private tab: AdminTab = 'devices';
  private devices: DicomDevice[] = [];
  private users: AdminUser[] = [];
  private busy = false;
  private sourcesOffset = 0;
  /** 审计日志分页与筛选状态（tab 内持久，切换 tab 保留）。 */
  private auditOffset = 0;
  private auditTotal = 0;
  private auditFilters: AuditLogFilters = {};
  /** 工作量筛选状态（tab 内持久，切换 tab 保留）。 */
  private workloadFilters: WorkloadFilters = {};
  /** 渲染代际：每次渲染自增；过期渲染不得写 DOM（防快速点击时的交错渲染）。 */
  private renderGeneration = 0;

  constructor(private readonly reportError: (message: string) => void) {
    element<HTMLButtonElement>('admin-console-btn').addEventListener('click', () => void this.open());
    element<HTMLButtonElement>('admin-console-close').addEventListener('click', () => this.dialog.close());
    element<HTMLButtonElement>('admin-console-refresh').addEventListener('click', () => void this.refresh());
    for (const button of document.querySelectorAll<HTMLButtonElement>('[data-admin-tab]')) {
      this.wireTabButton(button);
    }
    this.ensureAuditTab();
    this.ensureWorkloadTab();
  }

  /** tab 按钮点击：切换高亮 + 刷新当前视图。 */
  private wireTabButton(button: HTMLButtonElement): void {
    button.addEventListener('click', () => {
      this.tab = button.dataset.adminTab as AdminTab;
      for (const candidate of document.querySelectorAll<HTMLButtonElement>('[data-admin-tab]')) {
        candidate.classList.toggle('active', candidate === button);
      }
      void this.refresh();
    });
  }

  /**
   * 「审计日志」tab 按钮由本类补挂（index.html 的 tab 按钮由管理端其它
   * 并行任务维护，不在此改静态标记 —— 避免与并行任务冲突）。
   */
  private ensureAuditTab(): void {
    const nav = document.querySelector<HTMLElement>('.admin-console-tabs');
    if (!nav || nav.querySelector('[data-admin-tab="audit"]')) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.adminTab = 'audit';
    button.textContent = '审计日志';
    nav.append(button);
    this.wireTabButton(button);
  }

  /**
   * 「工作量」tab 按钮由本类补挂（与审计日志同模式：不改 index.html 静态标记，
   * 避免与并行任务冲突）。
   */
  private ensureWorkloadTab(): void {
    const nav = document.querySelector<HTMLElement>('.admin-console-tabs');
    if (!nav || nav.querySelector('[data-admin-tab="workload"]')) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.adminTab = 'workload';
    button.textContent = '工作量';
    nav.append(button);
    this.wireTabButton(button);
  }

  async open(): Promise<void> {
    if (!this.dialog.open) this.dialog.showModal();
    await this.refresh();
  }

  close(): void {
    if (this.dialog.open) this.dialog.close();
  }

  private showError(message: string): void {
    this.error.textContent = message;
    this.error.classList.remove('dialog-success');
    this.error.hidden = false;
    this.reportError(message);
  }

  private showSuccess(message: string): void {
    this.error.textContent = message;
    this.error.classList.add('dialog-success');
    this.error.hidden = false;
  }

  private clearError(): void {
    this.error.hidden = true;
  }

  async refresh(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.clearError();
    try {
      const [devices, users] = await Promise.all([listDevices(), listUsers()]);
      this.devices = devices;
      this.users = users;
      if (this.tab === 'devices') await this.renderDevices();
      else if (this.tab === 'sources') await this.renderSources();
      else if (this.tab === 'audit') await this.renderAudit();
      else if (this.tab === 'workload') await this.renderWorkload();
      else await this.renderGrants();
    } catch (error) {
      this.showError(errorMessage(error));
    } finally {
      this.busy = false;
    }
  }

  private activeDevices(): DicomDevice[] {
    return this.devices.filter((device) => device.status === 'active');
  }

  private deviceOptions(selectedId: string | null, placeholder: string): HTMLSelectElement {
    const select = document.createElement('select');
    const placeholderOption = document.createElement('option');
    placeholderOption.value = '';
    placeholderOption.textContent = placeholder;
    select.append(placeholderOption);
    for (const device of this.activeDevices()) {
      const option = document.createElement('option');
      option.value = device.id;
      option.textContent = `${device.name}（${device.calling_ae_title}）`;
      if (device.id === selectedId) option.selected = true;
      select.append(option);
    }
    return select;
  }

  private async renderDevices(): Promise<void> {
    const generation = ++this.renderGeneration;
    const fragment = document.createDocumentFragment();

    const form = document.createElement('form');
    form.className = 'admin-device-form';
    const fields: Array<[string, string, string, string]> = [
      ['device-name', '名称', '如：CT 室西门子', 'text'],
      ['device-ae', 'AE Title', '如：CTROOM1', 'text'],
      ['device-ip', '来源 IP', '如：192.168.1.50', 'text'],
      ['device-modality', '模态提示（可选）', 'CT / MR / DR', 'text'],
    ];
    for (const [id, label, placeholder, type] of fields) {
      const wrapper = document.createElement('label');
      wrapper.textContent = label;
      const input = document.createElement('input');
      input.type = type;
      input.id = id;
      input.placeholder = placeholder;
      wrapper.append(input);
      form.append(wrapper);
    }
    const register = document.createElement('button');
    register.type = 'submit';
    register.className = 'command-button';
    register.textContent = '注册设备';
    form.append(register);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      void this.register();
    });
    fragment.append(form);

    const list = document.createElement('div');
    list.className = 'admin-list';
    if (this.devices.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'admin-empty';
      empty.textContent = '暂无设备。设备可由 DIMSE 入站自动发现，或在上方手动注册。';
      list.append(empty);
    }
    for (const device of this.devices) {
      const row = document.createElement('div');
      row.className = 'admin-row';
      const info = document.createElement('div');
      info.className = 'admin-row-info';
      const title = document.createElement('strong');
      title.textContent = device.name;
      const meta = document.createElement('span');
      meta.textContent = [
        device.calling_ae_title,
        device.source_ip,
        device.modality_hint ?? '',
      ].filter(Boolean).join(' · ');
      info.append(title, meta);
      const status = document.createElement('span');
      status.className = 'admin-status';
      status.dataset.status = device.status;
      status.textContent = { pending: '待批准', active: '已启用', disabled: '已禁用' }[device.status] ?? device.status;
      const actions = document.createElement('div');
      actions.className = 'admin-row-actions';
      if (device.status === 'pending') {
        const approve = document.createElement('button');
        approve.type = 'button';
        approve.className = 'command-button';
        approve.textContent = '批准';
        approve.addEventListener('click', () => void this.approve(device));
        actions.append(approve);
      }
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'command-button';
      toggle.textContent = device.status === 'disabled' ? '启用' : '禁用';
      if (device.status === 'pending') toggle.disabled = true;
      else toggle.addEventListener('click', () => void this.toggleStatus(device));
      actions.append(toggle);
      row.append(info, status, actions);
      list.append(row);
    }
    fragment.append(list);
    if (generation !== this.renderGeneration) return;
    this.body.replaceChildren(fragment);
  }

  private async register(): Promise<void> {
    const name = element<HTMLInputElement>('device-name').value.trim();
    const ae = element<HTMLInputElement>('device-ae').value.trim();
    const ip = element<HTMLInputElement>('device-ip').value.trim();
    const modality = element<HTMLInputElement>('device-modality').value.trim() || null;
    if (!name || !ae || !ip) {
      this.showError('名称、AE Title 与来源 IP 不能为空');
      return;
    }
    this.clearError();
    try {
      await registerDevice(name, ae, ip, modality);
      await this.refresh();
    } catch (error) {
      this.showError(errorMessage(error));
    }
  }

  private async approve(device: DicomDevice): Promise<void> {
    this.clearError();
    try {
      await approveDevice(device.id, device.name, device.modality_hint);
      await this.refresh();
    } catch (error) {
      this.showError(errorMessage(error));
    }
  }

  private async toggleStatus(device: DicomDevice): Promise<void> {
    this.clearError();
    try {
      await setDeviceStatus(device.id, device.status === 'disabled' ? 'active' : 'disabled');
      await this.refresh();
    } catch (error) {
      this.showError(errorMessage(error));
    }
  }

  private async renderSources(): Promise<void> {
    const generation = ++this.renderGeneration;
    const fragment = document.createDocumentFragment();
    const activeDevices = this.activeDevices();
    if (activeDevices.length === 0) {
      const hint = document.createElement('p');
      hint.className = 'admin-empty';
      hint.textContent = '还没有已启用的设备。请先在「设备」页注册并批准设备，再来归属历史序列。';
      fragment.append(hint);
      if (generation !== this.renderGeneration) return;
      this.body.replaceChildren(fragment);
      return;
    }

    const bulk = document.createElement('div');
    bulk.className = 'admin-bulk';
    const bulkLabel = document.createElement('span');
    bulkLabel.textContent = '批量归属本页全部序列到：';
    const bulkSelect = this.deviceOptions(null, '选择设备');
    const bulkButton = document.createElement('button');
    bulkButton.type = 'button';
    bulkButton.className = 'command-button';
    bulkButton.textContent = '归属本页';
    bulkButton.addEventListener('click', () => void this.bulkResolve(bulkSelect.value));
    bulk.append(bulkLabel, bulkSelect, bulkButton);
    fragment.append(bulk);

    let entries: SeriesSourceEntry[] = [];
    try {
      entries = await listSeriesSources(true, 50, this.sourcesOffset);
    } catch (error) {
      this.showError(errorMessage(error));
      return;
    }
    const list = document.createElement('div');
    list.className = 'admin-list';
    if (entries.length === 0 && this.sourcesOffset === 0) {
      const empty = document.createElement('p');
      empty.className = 'admin-empty';
      empty.textContent = '没有待归属的序列。';
      list.append(empty);
    }
    for (const entry of entries) {
      const row = document.createElement('div');
      row.className = 'admin-row';
      const info = document.createElement('div');
      info.className = 'admin-row-info';
      const title = document.createElement('strong');
      title.textContent = entry.patient_name || entry.patient_id;
      const meta = document.createElement('span');
      meta.textContent = [
        entry.modality ?? '',
        entry.description ?? '',
        `${entry.instance_count} 帧`,
      ].filter(Boolean).join(' · ');
      info.append(title, meta);
      const status = document.createElement('span');
      status.className = 'admin-status';
      status.dataset.status = 'pending';
      status.textContent = SOURCE_STATUS_LABELS[entry.source_status] ?? entry.source_status;
      const actions = document.createElement('div');
      actions.className = 'admin-row-actions';
      const select = this.deviceOptions(null, '归属到设备');
      const resolve = document.createElement('button');
      resolve.type = 'button';
      resolve.className = 'command-button';
      resolve.textContent = '归属';
      resolve.addEventListener('click', () => void this.resolve(entry.series_uid, select.value));
      actions.append(select, resolve);
      row.append(info, status, actions);
      list.append(row);
    }
    fragment.append(list);

    const pager = document.createElement('div');
    pager.className = 'admin-pager';
    const previous = document.createElement('button');
    previous.type = 'button';
    previous.className = 'command-button';
    previous.textContent = '上一页';
    previous.disabled = this.sourcesOffset === 0;
    previous.addEventListener('click', () => {
      this.sourcesOffset = Math.max(0, this.sourcesOffset - 50);
      void this.renderSources();
    });
    const next = document.createElement('button');
    next.type = 'button';
    next.className = 'command-button';
    next.textContent = '下一页';
    next.disabled = entries.length < 50;
    next.addEventListener('click', () => {
      this.sourcesOffset += 50;
      void this.renderSources();
    });
    pager.append(previous, next);
    fragment.append(pager);
    if (generation !== this.renderGeneration) return;
    this.body.replaceChildren(fragment);
  }

  private async resolve(seriesUid: string, deviceId: string): Promise<void> {
    if (!deviceId) {
      this.showError('请先选择归属设备');
      return;
    }
    this.clearError();
    try {
      await resolveSeriesSource(seriesUid, deviceId);
      await this.renderSources();
    } catch (error) {
      this.showError(errorMessage(error));
    }
  }

  private async bulkResolve(deviceId: string): Promise<void> {
    if (!deviceId) {
      this.showError('请先选择归属设备');
      return;
    }
    if (!window.confirm('将本页全部待归属序列归属到该设备？序列来源将标记为可信。')) return;
    this.clearError();
    const entries = await listSeriesSources(true, 50, this.sourcesOffset);
    let succeeded = 0;
    const failures: string[] = [];
    for (const entry of entries) {
      try {
        await resolveSeriesSource(entry.series_uid, deviceId);
        succeeded += 1;
      } catch (error) {
        failures.push(`${entry.patient_name || entry.patient_id}: ${errorMessage(error)}`);
      }
    }
    if (failures.length > 0) {
      this.showError(`成功 ${succeeded} / ${entries.length}，失败：${failures.slice(0, 3).join('；')}`);
    }
    await this.renderSources();
  }

  private async renderGrants(): Promise<void> {
    const generation = ++this.renderGeneration;
    const fragment = document.createDocumentFragment();
    const activeDevices = this.activeDevices();
    const list = document.createElement('div');
    list.className = 'admin-list';
    if (this.users.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'admin-empty';
      empty.textContent = '暂无用户。';
      list.append(empty);
    }
    for (const user of this.users) {
      const row = document.createElement('div');
      row.className = 'admin-row admin-grant-row';
      const info = document.createElement('div');
      info.className = 'admin-row-info';
      const title = document.createElement('strong');
      title.textContent = user.display_name || user.username;
      const meta = document.createElement('span');
      meta.textContent = `${user.username} · ${user.role}${user.is_active ? '' : ' · 已停用'}`;
      info.append(title, meta);
      row.append(info);

      // 审核权限开关（模块 B：admin 显式授予 review_report；默认不给任何角色）
      const permBox = document.createElement('div');
      permBox.className = 'admin-grant-box';
      const permLabel = document.createElement('label');
      permLabel.title = '授予后该用户可审核提交的报告（审核人≠作者）';
      const permToggle = document.createElement('input');
      permToggle.type = 'checkbox';
      permToggle.disabled = true; // 查询到当前状态前先禁用
      try {
        const grants = await listUserPermissionGrants(user.id);
        permToggle.checked = grants.includes('review_report');
      } catch (error) {
        this.showError(errorMessage(error));
      }
      permToggle.disabled = false;
      permToggle.addEventListener('change', () => {
        void this.toggleReviewPermission(user, permToggle);
      });
      permLabel.append(permToggle, document.createTextNode('审核权限'));
      permBox.append(permLabel);
      row.append(permBox);

      const grantBox = document.createElement('div');
      grantBox.className = 'admin-grant-box';
      if (activeDevices.length === 0) {
        const hint = document.createElement('span');
        hint.textContent = '无已启用设备可授权';
        grantBox.append(hint);
      } else {
        let grants: string[] = [];
        try {
          grants = await listUserDeviceGrants(user.id);
        } catch (error) {
          this.showError(errorMessage(error));
        }
        const granted = new Set(grants);
        for (const device of activeDevices) {
          const label = document.createElement('label');
          const checkbox = document.createElement('input');
          checkbox.type = 'checkbox';
          checkbox.value = device.id;
          checkbox.checked = granted.has(device.id);
          label.append(checkbox, document.createTextNode(`${device.name}（${device.calling_ae_title}）`));
          grantBox.append(label);
        }
        const save = document.createElement('button');
        save.type = 'button';
        save.className = 'command-button';
        save.textContent = '保存授权';
        save.addEventListener('click', () => {
          const checked = Array.from(
            grantBox.querySelectorAll<HTMLInputElement>('input[type="checkbox"]:checked'),
          ).map((checkbox) => checkbox.value);
          void this.saveGrants(user, checked);
        });
        grantBox.append(save);
      }
      row.append(grantBox);
      list.append(row);
    }
    fragment.append(list);
    if (generation !== this.renderGeneration) return;
    this.body.replaceChildren(fragment);
  }

  private async saveGrants(user: AdminUser, deviceIds: string[]): Promise<void> {
    this.clearError();
    const label = user.display_name || user.username;
    if (deviceIds.length === 0) {
      const confirmed = window.confirm(
        `未勾选任何设备，保存将清空「${label}」的全部设备授权。确认继续？`,
      );
      if (!confirmed) return;
    }
    try {
      await replaceUserDeviceGrants(user.id, deviceIds);
      this.showSuccess(`已保存「${label}」的授权（${deviceIds.length} 台设备）。`);
      await this.renderGrants();
    } catch (error) {
      this.showError(errorMessage(error));
    }
  }

  /** 审核权限开关：授予/撤销 review_report（授予动作由后端写审计）。 */
  private async toggleReviewPermission(user: AdminUser, toggle: HTMLInputElement): Promise<void> {
    this.clearError();
    const label = user.display_name || user.username;
    const next = toggle.checked;
    // 先回滚视觉状态，失败时恢复
    toggle.disabled = true;
    try {
      await setUserPermissionGrant(user.id, 'review_report', next);
      this.showSuccess(next
        ? `已授予「${label}」审核权限。`
        : `已撤销「${label}」的审核权限。`);
    } catch (error) {
      toggle.checked = !next;
      this.showError(errorMessage(error));
    } finally {
      toggle.disabled = false;
    }
  }

  /** 审计日志：筛选条 + 列表 + 分页。 */
  private async renderAudit(): Promise<void> {
    const generation = ++this.renderGeneration;
    const fragment = document.createDocumentFragment();

    const filterBar = this.auditFilterBar();
    fragment.append(filterBar);

    const list = document.createElement('div');
    list.className = 'admin-list';
    let page;
    try {
      page = await listAuditLog({ ...this.auditFilters, limit: 50, offset: this.auditOffset });
    } catch (error) {
      this.showError(errorMessage(error));
      return;
    }
    this.auditTotal = page.total;
    if (page.items.length === 0 && this.auditOffset === 0) {
      const empty = document.createElement('p');
      empty.className = 'admin-empty';
      empty.textContent = '没有匹配的审计记录。';
      list.append(empty);
    }
    for (const entry of page.items) {
      list.append(this.auditRow(entry));
    }
    fragment.append(list);

    const pager = document.createElement('div');
    pager.className = 'admin-pager';
    const previous = document.createElement('button');
    previous.type = 'button';
    previous.className = 'command-button';
    previous.textContent = '上一页';
    previous.disabled = this.auditOffset === 0;
    previous.addEventListener('click', () => {
      this.auditOffset = Math.max(0, this.auditOffset - 50);
      void this.renderAudit();
    });
    const next = document.createElement('button');
    next.type = 'button';
    next.className = 'command-button';
    next.textContent = '下一页';
    next.disabled = this.auditOffset + 50 >= this.auditTotal;
    next.addEventListener('click', () => {
      this.auditOffset += 50;
      void this.renderAudit();
    });
    const summary = document.createElement('span');
    summary.textContent = `共 ${this.auditTotal} 条`;
    pager.append(previous, summary, next);
    fragment.append(pager);

    if (generation !== this.renderGeneration) return;
    this.body.replaceChildren(fragment);
  }

  private auditFilterBar(): HTMLElement {
    const bar = document.createElement('div');
    bar.className = 'admin-bulk';

    const action = document.createElement('select');
    const actionNone = document.createElement('option');
    actionNone.value = '';
    actionNone.textContent = '全部动作';
    action.append(actionNone);
    for (const [value, label] of Object.entries(AUDIT_ACTION_LABELS)) {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = label;
      option.selected = this.auditFilters.action === value;
      action.append(option);
    }

    const user = document.createElement('select');
    const userNone = document.createElement('option');
    userNone.value = '';
    userNone.textContent = '全部用户';
    user.append(userNone);
    for (const u of this.users) {
      const option = document.createElement('option');
      option.value = String(u.id);
      option.textContent = u.display_name || u.username;
      option.selected = this.auditFilters.user === u.id;
      user.append(option);
    }

    const from = document.createElement('input');
    from.type = 'date';
    from.value = this.auditFilters.from ?? '';
    const to = document.createElement('input');
    to.type = 'date';
    to.value = this.auditFilters.to ?? '';

    const patient = document.createElement('input');
    patient.type = 'text';
    patient.placeholder = '病人号';
    patient.value = this.auditFilters.patient ?? '';
    const study = document.createElement('input');
    study.type = 'text';
    study.placeholder = 'StudyInstanceUID';
    study.value = this.auditFilters.study ?? '';

    const query = document.createElement('button');
    query.type = 'button';
    query.className = 'command-button';
    query.textContent = '查询';
    query.addEventListener('click', () => {
      this.auditFilters = {
        action: action.value || undefined,
        user: user.value ? Number(user.value) : undefined,
        from: from.value || undefined,
        to: to.value || undefined,
        patient: patient.value.trim() || undefined,
        study: study.value.trim() || undefined,
      };
      this.auditOffset = 0;
      void this.renderAudit();
    });
    const reset = document.createElement('button');
    reset.type = 'button';
    reset.className = 'command-button';
    reset.textContent = '重置';
    reset.addEventListener('click', () => {
      this.auditFilters = {};
      this.auditOffset = 0;
      void this.renderAudit();
    });

    for (const child of [action, user, from, to, patient, study, query, reset] as HTMLElement[]) {
      bar.append(child);
    }
    return bar;
  }

  private auditRow(entry: AuditLogEntry): HTMLElement {
    const row = document.createElement('div');
    row.className = 'admin-row';
    const info = document.createElement('div');
    info.className = 'admin-row-info';
    const title = document.createElement('strong');
    const actionLabel = AUDIT_ACTION_LABELS[entry.action] ?? entry.action;
    const outcome = AUDIT_OUTCOME_LABELS[entry.outcome] ?? entry.outcome;
    const time = new Date(entry.occurred_at).toLocaleString();
    title.textContent = `${actionLabel} · ${entry.username ?? '(未知用户)'} · ${time}`;
    const meta = document.createElement('span');
    meta.textContent = [
      `结果：${outcome}`,
      entry.study_instance_uid ? `Study ${entry.study_instance_uid}` : '',
      entry.patient_id ? `病人 ${entry.patient_id}` : '',
      entry.client_ip ? `IP ${entry.client_ip}` : '',
      entry.detail ? `详情 ${(JSON.stringify(entry.detail) ?? '').slice(0, 120)}` : '',
    ]
      .filter(Boolean)
      .join(' · ');
    info.append(title, meta);
    row.append(info);
    return row;
  }

  /** 工作量视图：筛选条 + 分组指标表格 + 合计行。 */
  private async renderWorkload(): Promise<void> {
    const generation = ++this.renderGeneration;
    const fragment = document.createDocumentFragment();

    fragment.append(this.workloadFilterBar());

    let summary: WorkloadSummary;
    try {
      summary = await listWorkload(this.workloadFilters);
    } catch (error) {
      this.showError(errorMessage(error));
      return;
    }

    const table = document.createElement('table');
    table.style.width = '100%';
    table.style.borderCollapse = 'collapse';
    table.style.fontSize = '12px';
    const thead = document.createElement('thead');
    const headRow = document.createElement('tr');
    const headers = ['分组', '书写', '签发', '审核', '退回', '退回率', '平均耗时'];
    for (const text of headers) {
      const th = document.createElement('th');
      th.textContent = text;
      th.style.textAlign = 'left';
      th.style.padding = '6px 10px';
      th.style.borderBottom = '1px solid #2c4550';
      th.style.color = '#8fb3bd';
      headRow.append(th);
    }
    thead.append(headRow);
    table.append(thead);

    const body = document.createElement('tbody');
    if (summary.groups.length === 0) {
      const empty = document.createElement('tr');
      const cell = document.createElement('td');
      cell.colSpan = headers.length;
      cell.textContent = '该时间范围内没有工作量数据。';
      cell.style.padding = '12px';
      cell.style.color = '#8fb3bd';
      empty.append(cell);
      body.append(empty);
    }
    for (const group of summary.groups) {
      body.append(this.workloadRow(group.group, group, false));
    }
    body.append(this.workloadRow('合计', summary.total, true));
    table.append(body);
    fragment.append(table);

    if (generation !== this.renderGeneration) return;
    this.body.replaceChildren(fragment);
  }

  /** 单行指标单元格（分组名 + 各指标；合计行加粗）。 */
  private workloadRow(
    label: string,
    metrics: { written: number; signed: number; reviewed: number; rejected: number; reject_rate: number | null; avg_hours: number | null },
    total: boolean,
  ): HTMLTableRowElement {
    const tr = document.createElement('tr');
    const cells = [
      label,
      String(metrics.written),
      String(metrics.signed),
      String(metrics.reviewed),
      String(metrics.rejected),
      metrics.reject_rate === null ? '—' : `${(metrics.reject_rate * 100).toFixed(1)}%`,
      metrics.avg_hours === null ? '—' : `${metrics.avg_hours.toFixed(1)}h`,
    ];
    for (const text of cells) {
      const td = document.createElement('td');
      td.textContent = text;
      td.style.padding = '6px 10px';
      td.style.borderBottom = '1px solid #22333c';
      if (total) td.style.fontWeight = '600';
      tr.append(td);
    }
    return tr;
  }

  private workloadFilterBar(): HTMLElement {
    const bar = document.createElement('div');
    bar.className = 'admin-bulk';

    const from = document.createElement('input');
    from.type = 'date';
    from.value = this.workloadFilters.from ?? '';
    from.title = '起始日期（含）';
    const to = document.createElement('input');
    to.type = 'date';
    to.value = this.workloadFilters.to ?? '';
    to.title = '截止日期（含）';

    const groupBy = document.createElement('select');
    const options: Array<[NonNullable<WorkloadFilters['group_by']>, string]> = [
      ['doctor', '按医生'],
      ['institution', '按机构'],
      ['day', '按日期'],
    ];
    for (const [value, label] of options) {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = label;
      option.selected = (this.workloadFilters.group_by ?? 'doctor') === value;
      groupBy.append(option);
    }

    const query = document.createElement('button');
    query.type = 'button';
    query.className = 'command-button';
    query.textContent = '查询';
    query.addEventListener('click', () => {
      this.workloadFilters = {
        from: from.value || undefined,
        to: to.value || undefined,
        group_by: groupBy.value as WorkloadFilters['group_by'],
      };
      void this.renderWorkload();
    });
    const reset = document.createElement('button');
    reset.type = 'button';
    reset.className = 'command-button';
    reset.textContent = '重置';
    reset.addEventListener('click', () => {
      this.workloadFilters = {};
      void this.renderWorkload();
    });

    for (const child of [from, to, groupBy, query, reset] as HTMLElement[]) {
      bar.append(child);
    }
    return bar;
  }
}

function errorMessage(error: unknown): string {
  if (typeof error === 'string') return error;
  if (error instanceof Error) return error.message;
  return String(error);
}
