import { describe, expect, it } from 'vitest';
import { patientReportStatus, studyReportStatusText } from './app';
import type { PatientSummary } from './types';

/**
 * N-1 回归：患者列表报告状态徽标必须区分五态（待书写/书写中/待审核/审核中/已签发），
 * submitted / under_review 不能再落入 else 显示「已签发」。
 */

function summary(overrides: Partial<PatientSummary> = {}): PatientSummary {
  return {
    id: 1,
    patient_id: 'P1',
    issuer_of_patient_id: null,
    name: '测试',
    birth_date: null,
    sex: null,
    study_count: 1,
    series_count: 1,
    instance_count: 1,
    latest_study_date: null,
    pending_studies: 0,
    writing_studies: 0,
    locked_studies: 0,
    submitted_studies: 0,
    under_review_studies: 0,
    signed_studies: 0,
    ...overrides,
  };
}

describe('patientReportStatus', () => {
  it('maps all five report states to distinct badges', () => {
    expect(patientReportStatus(summary({ pending_studies: 1 }))).toEqual({
      text: '1 个检查待书写',
      key: 'pending',
    });
    expect(patientReportStatus(summary({ writing_studies: 1 }))).toEqual({
      text: '书写中',
      key: 'writing',
    });
    expect(patientReportStatus(summary({ locked_studies: 1 }))).toEqual({
      text: '已锁定',
      key: 'locked',
    });
    expect(patientReportStatus(summary({ submitted_studies: 1 }))).toEqual({
      text: '待审核',
      key: 'submitted',
    });
    expect(patientReportStatus(summary({ under_review_studies: 1 }))).toEqual({
      text: '审核中',
      key: 'under_review',
    });
    expect(patientReportStatus(summary({ signed_studies: 1 }))).toEqual({
      text: '已签发',
      key: 'signed',
    });
  });

  it('keeps legacy priority: locked > writing > pending > submitted > under_review > signed', () => {
    expect(
      patientReportStatus(summary({ pending_studies: 2, submitted_studies: 1, signed_studies: 1 })),
    ).toEqual({ text: '2 个检查待书写', key: 'pending' });
    expect(patientReportStatus(summary({ writing_studies: 1, under_review_studies: 1 }))).toEqual({
      text: '书写中',
      key: 'writing',
    });
    expect(patientReportStatus(summary({ submitted_studies: 1, signed_studies: 1 }))).toEqual({
      text: '待审核',
      key: 'submitted',
    });
    expect(patientReportStatus(summary({ under_review_studies: 1, signed_studies: 2 }))).toEqual({
      text: '审核中',
      key: 'under_review',
    });
  });

  it('falls back to signed only when nothing is in flight', () => {
    expect(patientReportStatus(summary({}))).toEqual({ text: '已签发', key: 'signed' });
    // 0 计数与缺失字段（旧后端/缓存）等价：空对象也回到已签发，不抛错。
    expect(patientReportStatus(summary({ pending_studies: 0, signed_studies: 0 }))).toEqual({
      text: '已签发',
      key: 'signed',
    });
  });
});

describe('studyReportStatusText', () => {
  it('labels every status the backend can return', () => {
    expect(studyReportStatusText('pending')).toBe('待书写');
    expect(studyReportStatusText('writing')).toBe('书写中');
    expect(studyReportStatusText('submitted')).toBe('待审核');
    expect(studyReportStatusText('under_review')).toBe('审核中');
    expect(studyReportStatusText('signed')).toBe('已签发');
  });
});
