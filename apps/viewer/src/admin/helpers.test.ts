import { describe, expect, it } from 'vitest';
import type { AdminUser, DicomDevice } from '../types';
import {
  addSectionToStructure,
  canRoleReviewReport,
  canRoleViewAbnormalStudies,
  collectDeviceModalities,
  createBlankTemplateStructure,
  createDefaultField,
  deviceIdsForModality,
  filterGrantableUsers,
  formatAuditAction,
  formatBytes,
  normalizeRolePermissions,
  validateTemplateStructure,
} from './helpers';

const sampleDevices: DicomDevice[] = [
  {
    id: 'd1',
    name: 'CT 1',
    calling_ae_title: 'CT1',
    source_ip: '10.0.0.1',
    modality_hint: 'CT',
    status: 'active',
    is_retrieval_source: false,
    retrieval_port: null,
    retrieval_use_tls: false,
    approved_at: '2026-01-01T00:00:00Z',
    linked_series_count: 10,
  },
  {
    id: 'd2',
    name: 'CT/MR Fusion',
    calling_ae_title: 'CTMR',
    source_ip: '10.0.0.2',
    modality_hint: 'CT, MR',
    status: 'active',
    is_retrieval_source: false,
    retrieval_port: null,
    retrieval_use_tls: false,
    approved_at: '2026-01-01T00:00:00Z',
    linked_series_count: 2,
  },
  {
    id: 'd3',
    name: 'Disabled DX',
    calling_ae_title: 'DX1',
    source_ip: '10.0.0.3',
    modality_hint: 'DX',
    status: 'disabled',
    is_retrieval_source: false,
    retrieval_port: null,
    retrieval_use_tls: false,
    approved_at: null,
    linked_series_count: 0,
  },
];

const sampleUsers: AdminUser[] = [
  {
    id: 1,
    username: 'admin',
    display_name: '管理员',
    role: 'admin',
    is_active: true,
    must_change_password: false,
    last_login_at: null,
    created_at: '2026-01-01T00:00:00Z',
  },
  {
    id: 2,
    username: 'dr.li',
    display_name: '李医生',
    role: 'radiologist',
    is_active: true,
    must_change_password: false,
    last_login_at: null,
    created_at: '2026-01-01T00:00:00Z',
  },
  {
    id: 3,
    username: 'tech.zhao',
    display_name: '赵技师',
    role: 'technician',
    is_active: false,
    must_change_password: false,
    last_login_at: null,
    created_at: '2026-01-01T00:00:00Z',
  },
];

describe('admin helpers permissions & grants', () => {
  it('enforces radiologist-only review_report matching backend', () => {
    expect(canRoleReviewReport('radiologist')).toBe(true);
    expect(canRoleReviewReport('admin')).toBe(false);
    expect(canRoleReviewReport('technician')).toBe(false);
    expect(canRoleViewAbnormalStudies('admin')).toBe(true);
    expect(canRoleViewAbnormalStudies('viewer')).toBe(false);
    expect(normalizeRolePermissions('admin', ['review_report', 'view_abnormal_studies'])).toEqual([
      'view_abnormal_studies',
    ]);
    expect(normalizeRolePermissions('viewer', ['review_report', 'view_abnormal_studies'])).toEqual([]);
    expect(normalizeRolePermissions('radiologist', ['review_report', 'view_abnormal_studies'])).toEqual([
      'review_report',
      'view_abnormal_studies',
    ]);
  });

  it('filters non-admin active users and selects active devices by modality', () => {
    expect(filterGrantableUsers(sampleUsers, false).map((u) => u.id)).toEqual([2]);
    expect(filterGrantableUsers(sampleUsers, true).map((u) => u.id)).toEqual([1, 2, 3]);
    expect(collectDeviceModalities(sampleDevices)).toEqual(['CT', 'MR']);
    expect(deviceIdsForModality(sampleDevices, 'ct')).toEqual(['d1', 'd2']);
    expect(deviceIdsForModality(sampleDevices, 'MR')).toEqual(['d2']);
    expect(deviceIdsForModality(sampleDevices, 'DX')).toEqual([]);
  });
});

describe('admin helpers template builder & formatting', () => {
  it('creates, updates, and validates structured templates', () => {
    const blank = createBlankTemplateStructure();
    expect(() => validateTemplateStructure(blank)).not.toThrow();

    const reduced = {
      schema_version: 1 as const,
      sections: blank.sections.filter((s) => s.id !== 'recommendation'),
    };
    const restored = addSectionToStructure(reduced, 'recommendation');
    expect(restored.sections.map((s) => s.id)).toEqual(['findings', 'impression', 'recommendation']);

    const choiceField = createDefaultField(blank, 'findings', 'choice');
    expect(choiceField.kind).toBe('choice');
    expect(choiceField.options?.length).toBeGreaterThan(0);
    expect(choiceField.id).toBe('f3');
  });

  it('rejects malformed structures with clear errors', () => {
    expect(() => validateTemplateStructure([])).toThrow();
    expect(() => validateTemplateStructure({ schema_version: 2, sections: [] })).toThrow(/schema_version/);
    expect(() =>
      validateTemplateStructure({
        schema_version: 1,
        sections: [{ id: 'findings', title: '所见', fields: [{ id: 'a', kind: 'number', label: '尺寸', min: 10, max: 5 }] }],
      }),
    ).toThrow(/最小值不能大于最大值/);
  });

  it('formats byte sizes and known audit actions', () => {
    expect(formatBytes(null)).toBe('--');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1024 * 1024)).toBe('1.00 MB');
    expect(formatAuditAction('sessions_revoked')).toBe('强制下线');
    expect(formatAuditAction('custom_event')).toBe('custom_event');
  });
});
