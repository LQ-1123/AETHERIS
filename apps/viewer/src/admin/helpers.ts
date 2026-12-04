import type {
  AdminUser,
  DicomDevice,
  ReportSectionId,
  ReportTemplateStructure,
  TemplateField,
  TemplateSection,
} from '../types';

export interface RetrievalQueryState {
  sourceId: string;
  patientId: string;
  modality: string;
  studyDateFrom: string;
  studyDateTo: string;
}

export function defaultRetrievalQueryState(): RetrievalQueryState {
  return {
    sourceId: '',
    patientId: '',
    modality: '',
    studyDateFrom: '',
    studyDateTo: '',
  };
}

/**
 * 与后端 `crates/pacs-web/src/clinical.rs#L221` 保持一致：
 * 仅放射科医师可获得 `review_report` 临床审签权限，`admin` 不可勾选。
 */
export function canRoleReviewReport(role: string): boolean {
  return role === 'radiologist';
}

export function canRoleViewAbnormalStudies(role: string): boolean {
  return role === 'admin' || role === 'radiologist' || role === 'technician';
}

export function normalizeRolePermissions(role: string, requested: string[]): string[] {
  const next: string[] = [];
  if (canRoleReviewReport(role) && requested.includes('review_report')) {
    next.push('review_report');
  }
  if (canRoleViewAbnormalStudies(role) && requested.includes('view_abnormal_studies')) {
    next.push('view_abnormal_studies');
  }
  return next;
}

export function filterGrantableUsers(users: AdminUser[], includeHidden: boolean): AdminUser[] {
  if (includeHidden) return users;
  return users.filter((user) => user.role !== 'admin' && user.is_active);
}

export function deviceIdsForModality(devices: DicomDevice[], modality: string): string[] {
  const target = modality.trim().toUpperCase();
  return devices
    .filter((device) => device.status === 'active')
    .filter((device) => {
      if (!target) return true;
      const hint = (device.modality_hint ?? '').toUpperCase();
      return hint.split(/[\s,/|]+/).some((token) => token === target);
    })
    .map((device) => device.id);
}

export function collectDeviceModalities(devices: DicomDevice[]): string[] {
  const set = new Set<string>();
  for (const device of devices) {
    if (device.status !== 'active' || !device.modality_hint) continue;
    for (const token of device.modality_hint.toUpperCase().split(/[\s,/|]+/)) {
      const clean = token.trim();
      if (clean) set.add(clean);
    }
  }
  return Array.from(set).sort();
}

export const REPORT_SECTION_TITLES: Record<ReportSectionId, string> = {
  findings: '影像所见',
  impression: '诊断意见',
  recommendation: '建议',
};

export function createBlankTemplateStructure(): ReportTemplateStructure {
  return {
    schema_version: 1,
    sections: [
      {
        id: 'findings',
        title: '影像所见',
        fields: [
          { id: 'f1', kind: 'text', label: '检查技术', required: true },
          { id: 'f2', kind: 'text', label: '主要所见' },
        ],
      },
      {
        id: 'impression',
        title: '诊断意见',
        fields: [{ id: 'i1', kind: 'text', label: '诊断意见', required: true }],
      },
      {
        id: 'recommendation',
        title: '建议',
        fields: [{ id: 'r1', kind: 'text', label: '随访及进一步检查建议' }],
      },
    ],
  };
}

export function nextFieldId(structure: ReportTemplateStructure, sectionId: ReportSectionId): string {
  const existing = new Set<string>();
  for (const section of structure.sections) {
    for (const field of section.fields) existing.add(field.id);
  }
  const prefix = sectionId === 'findings' ? 'f' : sectionId === 'impression' ? 'i' : 'r';
  let index = 1;
  while (existing.has(`${prefix}${index}`)) index += 1;
  return `${prefix}${index}`;
}

export function cloneStructure(structure: ReportTemplateStructure): ReportTemplateStructure {
  return JSON.parse(JSON.stringify(structure)) as ReportTemplateStructure;
}

export function addSectionToStructure(
  structure: ReportTemplateStructure,
  sectionId: ReportSectionId,
): ReportTemplateStructure {
  if (structure.sections.some((section) => section.id === sectionId)) return structure;
  const order: ReportSectionId[] = ['findings', 'impression', 'recommendation'];
  const nextSection: TemplateSection = {
    id: sectionId,
    title: REPORT_SECTION_TITLES[sectionId],
    fields: [],
  };
  const sections = [...structure.sections, nextSection].sort(
    (a, b) => order.indexOf(a.id) - order.indexOf(b.id),
  );
  return { ...structure, sections };
}

export function createDefaultField(
  structure: ReportTemplateStructure,
  sectionId: ReportSectionId,
  kind: TemplateField['kind'] = 'text',
): TemplateField {
  const id = nextFieldId(structure, sectionId);
  if (kind === 'choice') {
    return {
      id,
      kind: 'choice',
      label: '新选择字段',
      options: [
        { id: 'normal', label: '未见明显异常' },
        { id: 'abnormal', label: '存在异常', expands: true },
      ],
    };
  }
  if (kind === 'number') {
    return { id, kind: 'number', label: '新数值测量', unit: 'mm' };
  }
  return { id, kind: 'text', label: '新文本字段' };
}

export function validateTemplateStructure(raw: unknown): ReportTemplateStructure {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('模板结构必须是 JSON 对象');
  }
  const obj = raw as Partial<ReportTemplateStructure>;
  if (obj.schema_version !== 1) throw new Error('模板 schema_version 必须为 1');
  if (!Array.isArray(obj.sections) || obj.sections.length === 0 || obj.sections.length > 3) {
    throw new Error('sections 必须包含 1-3 个章节');
  }
  const allowed: ReportSectionId[] = ['findings', 'impression', 'recommendation'];
  const seenSections = new Set<string>();
  const seenFields = new Set<string>();
  for (const section of obj.sections) {
    if (!section || typeof section !== 'object') throw new Error('章节必须是对象');
    if (!allowed.includes(section.id) || seenSections.has(section.id)) {
      throw new Error(`非法或重复章节 id: ${String(section.id)}`);
    }
    seenSections.add(section.id);
    if (!Array.isArray(section.fields)) throw new Error(`章节 ${section.id} 的 fields 必须是数组`);
    if (section.fields.length > 64) throw new Error(`章节 ${section.id} 字段数不能超过 64`);
    for (const field of section.fields) {
      if (!field || typeof field !== 'object') throw new Error('字段必须是对象');
      if (!field.id || !String(field.id).trim()) throw new Error('字段缺少 id');
      if (seenFields.has(field.id)) throw new Error(`字段 id 重复: ${field.id}`);
      seenFields.add(field.id);
      if (!field.label || !String(field.label).trim() || String(field.label).length > 120) {
        throw new Error(`字段 ${field.id} 的名称不能为空且不能超过 120 个字符`);
      }
      if (!['text', 'choice', 'number'].includes(field.kind)) {
        throw new Error(`字段 ${field.id} 的类型不支持`);
      }
      if (field.kind === 'choice') {
        if (!Array.isArray(field.options) || field.options.length === 0 || field.options.length > 64) {
          throw new Error(`选择字段 ${field.id} 必须至少有 1 个选项`);
        }
        const seenOptions = new Set<string>();
        for (const opt of field.options) {
          if (!opt.id?.trim() || !opt.label?.trim()) {
            throw new Error(`选择字段 ${field.id} 存在空白选项 ID 或名称`);
          }
          if (seenOptions.has(opt.id)) {
            throw new Error(`选择字段 ${field.id} 的选项 ID 重复: ${opt.id}`);
          }
          seenOptions.add(opt.id);
        }
      }
      if (field.kind === 'number' && field.min != null && field.max != null && field.min > field.max) {
        throw new Error(`数值字段 ${field.id} 的最小值不能大于最大值`);
      }
    }
  }
  return obj as ReportTemplateStructure;
}

export function formatBytes(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '--';
  if (value < 1024) return `${value} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let size = value / 1024;
  let unit = units[0];
  for (let index = 1; index < units.length && size >= 1024; index += 1) {
    size /= 1024;
    unit = units[index];
  }
  return `${size.toFixed(size >= 10 ? 1 : 2)} ${unit}`;
}

export function formatDateTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', { hour12: false });
}

export function localDate(date: Date): string {
  const offset = date.getTimezoneOffset() * 60_000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 10);
}

export function exportCsv(filename: string, headers: string[], rows: Array<Array<string | number>>): void {
  const lines = [headers, ...rows].map((columns) =>
    columns.map((value) => `"${String(value ?? '').replace(/"/g, '""')}"`).join(','),
  );
  const blob = new Blob([`\uFEFF${lines.join('\r\n')}`], { type: 'text/csv;charset=utf-8' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  link.click();
  URL.revokeObjectURL(link.href);
}

export const AUDIT_ACTION_LABELS: Record<string, string> = {
  login: '用户登录',
  logout: '退出登录',
  token_refresh: '令牌刷新',
  password_change: '修改密码',
  password_reset_requested: '申请密码重置',
  password_reset_approved: '批准密码重置',
  password_reset_rejected: '拒绝密码重置',
  user_created: '创建账号',
  user_modified: '更新账号',
  user_deactivated: '停用账号',
  sessions_revoked: '强制下线',
  query_images: '查询影像',
  retrieve_images: '调阅影像',
  store_images: '上传影像',
  delete_images: '删除影像',
  view_audit_log: '查看审计',
  device_registered: '注册设备',
  device_approved: '批准设备',
  device_updated: '编辑/状态变更设备',
  device_deleted: '删除设备',
  device_grant_changed: '变更设备授权',
  router_configuration_changed: '变更路由配置',
  institution_settings_changed: '变更机构设置',
  study_qc_changed: '变更影像质控',
  report_drafted: '保存报告草稿',
  report_ai_generated: 'AI 整理报告',
  report_returned: '退回报告',
  report_signed: '签发报告',
  report_amendment_started: '发起报告修订',
  report_template_created: '新建报告模板',
  report_template_drafted: '保存模板草稿',
  report_template_published: '发布报告模板',
  report_template_archived: '归档报告模板',
  exam_request_created: '创建申请单',
  exam_request_updated: '更新申请单',
  exam_request_bound: '绑定申请单',
  work_item_claimed: '认领工作项',
  work_item_assigned: '分派工作项',
};

export function formatAuditAction(action: string): string {
  return AUDIT_ACTION_LABELS[action] ?? action;
}
