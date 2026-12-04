import type { AdminUser, DicomDevice, PasswordResetRequest } from '../types';

export type ToolAdminTab = 'transform-tasks' | 'lifecycle';
export type AdminTab =
  | 'overview'
  | 'devices'
  | 'retrieval'
  | 'routes'
  | 'accounts'
  | 'grants'
  | 'password-resets'
  | 'service-accounts'
  | 'lifecycle'
  | 'transform-tasks'
  | 'sources'
  | 'report-templates'
  | 'workload'
  | 'settings'
  | 'audit-logs';

export const TAB_HEADINGS: Record<AdminTab, [string, string]> = {
  overview: ['运维总览', '磁盘容量、本机节点、异常任务与待办事项'],
  devices: ['设备接入', '管理入站 DICOM 设备台账与观测对端采纳'],
  retrieval: ['外部 PACS', '查询外院检查并拉取入库；检索源配置可按需展开'],
  routes: ['出站路由', '目的地配置、在线拓扑、自动转发规则与投递重放'],
  accounts: ['账号管理', '机构员工账号、角色权限联动与强制下线'],
  grants: ['用户授权', '按设备范围批量控制非管理员账号的影像访问边界'],
  'password-resets': ['密码重置审核', '核验身份后批准或拒绝自助重置申请，不接触密码原文'],
  'service-accounts': ['服务账号', '管理 HIS/RIS/AI 系统对接 API Key 与作用域'],
  lifecycle: ['生命周期管理', '存储层级检索、自动策略预演、Legal Hold 与清除审批'],
  'transform-tasks': ['转换任务', 'DICOM 标签修订与版本回滚后台流水'],
  sources: ['来源异常复核', '将历史未归属或来源冲突序列归属到已启用设备'],
  'report-templates': ['报告模板', '新建或可视化编辑结构化模板，经科室确认后发布'],
  workload: ['工作量统计', '按人员与日期汇总报告及申请单工作量'],
  settings: ['机构设置', '本机节点信息、报告审核闭环与报告语言助手（LLM）'],
  'audit-logs': ['全院审计日志', '按人员、动作、患者与时间检索合规操作记录'],
};

export interface AdminTabContext {
  readonly body: HTMLElement;
  showError(message: string): void;
  showSuccess(message: string): void;
  clearError(): void;
  selectTab(tab: AdminTab, subTab?: string): void;
  consumeSubTab(): string | null;
  refresh(): Promise<void>;
  setDirty(dirty: boolean): void;
  isCurrent(generation: number, tab: AdminTab): boolean;
  nextRenderGeneration(): number;
  getDevices(force?: boolean): Promise<DicomDevice[]>;
  setDevices(devices: DicomDevice[]): void;
  getUsers(force?: boolean): Promise<AdminUser[]>;
  setUsers(users: AdminUser[]): void;
  getPasswordResetRequests(force?: boolean): Promise<PasswordResetRequest[]>;
  setPasswordResetRequests(requests: PasswordResetRequest[]): void;
}

export function element<T extends HTMLElement = HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) throw new Error(`缺少元素 #${id}`);
  return found as T;
}

export function errorMessage(error: unknown): string {
  if (typeof error === 'string') return error;
  if (error instanceof Error) return error.message;
  return String(error);
}

export function labelled(labelText: string, control: HTMLElement): HTMLLabelElement {
  const label = document.createElement('label');
  const caption = document.createElement('span');
  caption.textContent = labelText;
  label.append(caption, control);
  return label;
}

export function checkboxLabel(labelText: string, control: HTMLInputElement): HTMLLabelElement {
  const label = labelled(labelText, control);
  label.classList.add('admin-checkbox-field');
  return label;
}

export function accountInput(labelText: string, placeholder: string, type: string) {
  const label = document.createElement('label');
  const caption = document.createElement('span');
  caption.textContent = labelText;
  label.append(caption);
  const input = document.createElement('input');
  input.type = type;
  input.placeholder = placeholder;
  input.required = labelText !== '姓名';
  label.append(input);
  return { label, input };
}

export function roleSelect(selected: string): HTMLSelectElement {
  const select = document.createElement('select');
  const roles: Array<[string, string]> = [
    ['admin', '管理员'],
    ['radiologist', '放射科医师'],
    ['technician', '技师'],
    ['viewer', '只读'],
  ];
  for (const [value, label] of roles) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = label;
    option.selected = value === selected;
    select.append(option);
  }
  return select;
}

export function actionButton(
  label: string,
  action: () => void,
  variant: 'default' | 'primary' | 'danger' | 'warning' = 'default',
): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'command-button';
  if (variant !== 'default') button.classList.add(variant);
  button.textContent = label;
  button.addEventListener('click', action);
  return button;
}

export function deviceOptions(
  devices: DicomDevice[],
  selectedId: string | null,
  placeholder: string,
): HTMLSelectElement {
  const select = document.createElement('select');
  const placeholderOption = document.createElement('option');
  placeholderOption.value = '';
  placeholderOption.textContent = placeholder;
  select.append(placeholderOption);
  const active = devices.filter((device) => device.status === 'active');
  const options = [...active];
  const selected = selectedId ? devices.find((device) => device.id === selectedId) : undefined;
  if (selected && selected.status !== 'active') options.push(selected);
  for (const device of options) {
    const option = document.createElement('option');
    option.value = device.id;
    option.textContent = `${device.name}（${device.calling_ae_title}）${
      device.status === 'active' ? '' : ` · ${device.status === 'pending' ? '待批准' : '已禁用'}`
    }`;
    if (device.id === selectedId) option.selected = true;
    if (device.id === selectedId && device.status !== 'active') option.disabled = true;
    select.append(option);
  }
  return select;
}

export function renderLoading(body: HTMLElement, text = '正在加载数据...'): void {
  const box = document.createElement('div');
  box.className = 'admin-loading';
  box.innerHTML = `<span class="spinner" aria-hidden="true"></span><span>${text}</span>`;
  body.replaceChildren(box);
}
