import { mockIPC, mockWindows } from '@tauri-apps/api/mocks';
import type { RouteDestination } from './types';

export interface PasswordResetAcceptanceState {
  calls: Array<{ command: string; args: Record<string, unknown> }>;
  approved: boolean;
  reviewRequired: boolean;
  hangRouterTest: boolean;
}

declare global {
  interface Window {
    __passwordResetAcceptance?: PasswordResetAcceptanceState;
  }
}

export function installPasswordResetAcceptanceMock(): void {
  const state: PasswordResetAcceptanceState = {
    calls: [],
    approved: false,
    reviewRequired: false,
    hangRouterTest: false,
  };
  let adopted = false;
  let routeDestinations: RouteDestination[] = [{
    id: '00000000-0000-4000-8000-000000000602', institution_id: 1, name: '院内归档', device_id: null, device_name: null, device_status: null,
    protocol: 'dimse' as const, enabled: true, approval_status: 'approved' as const, approved_at: '2026-08-19T01:00:00Z', host: '10.0.0.9', port: 11112,
    called_ae_title: 'ARCHIVE', calling_ae_title: 'REMOTE_PACS', use_tls: false, stow_url: null, has_auth_token: false, has_ca_certificate: false,
    status: 'unknown' as const, last_checked_at: null, last_success_at: null, last_latency_ms: null, last_error: null, created_at: '2026-08-19T01:00:00Z', updated_at: '2026-08-19T01:00:00Z',
  }];
  window.__passwordResetAcceptance = state;
  mockWindows('main');
  const invokeHandler = async (command: string, payload?: Record<string, unknown>): Promise<unknown> => {
    const args = (payload ?? {}) as Record<string, unknown>;
    state.calls.push({ command, args });
    if (command === 'local_stack_info') return null;
    if (command === 'plugin:event|listen' || command === 'plugin:event|unlisten') return null;
    if (command === 'remote_login') {
      return {
        id: 1,
        username: 'admin.wang',
        display_name: '王管理员',
        role: 'admin',
        institution_id: 1,
        institution_name: '中心医院',
      };
    }
    if (command === 'list_window_presets' || command === 'list_queue_studies') return [];
    if (command === 'transform_schema') return { manual_tags: [] };
    if (command === 'transform_jobs') return [{
      id: '00000000-0000-4000-8000-000000000701', mode: 'clinical_correction',
      target: { target_type: 'study', key: '1.2.840.113619.2.55.3.604688123.20260821' },
      status: 'succeeded', reason: '修正检查描述与申请单一致', progress_completed: 186,
      progress_total: 186, pixel_risk: 'none', error_message: null,
      created_at: '2026-08-21T02:18:00Z', completed_at: '2026-08-21T02:18:42Z',
    }, {
      id: '00000000-0000-4000-8000-000000000702', mode: 'rollback',
      target: { target_type: 'instance', key: '1.2.840.113619.2.55.3.604688123.7' },
      status: 'running', reason: '回滚至上一个已确认版本', progress_completed: 42,
      progress_total: 96, pixel_risk: 'none', error_message: null,
      created_at: '2026-08-21T02:24:00Z', completed_at: null,
    }];
    if (command === 'request_password_reset') return null;
    if (command === 'list_devices') return [{
      id: '00000000-0000-4000-8000-000000000603', name: '已批准 CT', calling_ae_title: 'CTROOM1', source_ip: '10.0.0.7', modality_hint: 'CT',
      status: 'active', is_retrieval_source: false, retrieval_port: null, retrieval_use_tls: false, approved_at: '2026-08-19T01:00:00Z', linked_series_count: 46,
    }, ...(adopted ? [{
      id: '00000000-0000-4000-8000-000000000601', name: '设备 OBS_PACS', calling_ae_title: 'OBS_PACS', source_ip: '10.0.0.8', modality_hint: null,
      status: 'pending', is_retrieval_source: false, retrieval_port: null, retrieval_use_tls: false, approved_at: null, linked_series_count: 0,
    }] : [])];
    if (command === 'list_series_sources') return [];
    if (command === 'list_users') {
      return [
        {
          id: 1,
          username: 'admin.wang',
          display_name: '王管理员',
          role: 'admin',
          is_active: true,
          must_change_password: false,
          last_login_at: '2026-08-18T11:30:00Z',
          created_at: '2026-01-01T08:00:00Z',
        },
        {
          id: 8,
          username: 'doctor.li',
          display_name: '李医生',
          role: 'radiologist',
          is_active: true,
          must_change_password: false,
          last_login_at: '2026-08-18T10:12:00Z',
          created_at: '2026-03-01T08:00:00Z',
        },
      ];
    }
    if (command === 'list_user_device_grants') {
      return ['00000000-0000-4000-8000-000000000603'];
    }
    if (command === 'list_user_permissions') return [];
    if (command === 'workload_report') return [{
      user_id: 8,
      username: 'doctor.li',
      display_name: '李医生',
      role: 'radiologist',
      draft_reports: 2,
      submitted_reports: 1,
      under_review_reports: 1,
      signed_status_reports: 12,
      signed_reports: 13,
      reviews_completed: 8,
      reviewer_modifications: 1,
      exam_requests_created: 0,
    }];
    if (command === 'retrieval_get') return [];
    if (command === 'get_institution_settings') {
      return { review_required: state.reviewRequired };
    }
    if (command === 'update_institution_settings') {
      state.reviewRequired = Boolean(args.reviewRequired);
      return { review_required: state.reviewRequired };
    }
    if (command === 'list_password_reset_requests') {
      return state.approved ? [] : [{
        id: 17,
        user_id: 8,
        username: 'doctor.li',
        display_name: '李医生',
        status: 'pending',
        requested_at: '2026-08-18T12:05:00+08:00',
        reviewed_by: null,
        reviewer_name: null,
        reviewed_at: null,
      }];
    }
    if (command === 'review_password_reset_request') {
      state.approved = Boolean(args.approve);
      return {
        id: Number(args.requestId),
        user_id: 8,
        username: 'doctor.li',
        display_name: '李医生',
        status: state.approved ? 'approved' : 'rejected',
        requested_at: '2026-08-18T12:05:00+08:00',
        reviewed_by: 1,
        reviewer_name: 'admin.wang',
        reviewed_at: '2026-08-18T12:08:00+08:00',
      };
    }
    if (command === 'router_get') {
      const path = String(args.path ?? '');
      if (path === 'node') return { ae_title: 'REMOTE_PACS', listen_host: '127.0.0.1', listen_port: 11113 };
      if (path.startsWith('peers')) return [{
        id: 71, institution_id: 1, calling_ae_title: 'OBS_PACS', remote_host: '10.0.0.8', status: 'recent',
        active_associations: 0, association_count: 4, first_seen_at: '2026-08-20T01:00:00Z', last_seen_at: '2026-08-20T02:00:00Z', last_disconnected_at: '2026-08-20T02:01:00Z',
      }];
      if (path === 'destinations') return routeDestinations;
    }
    if (command === 'router_write') {
      const path = String(args.path ?? '');
      if (path.endsWith('/adopt')) { adopted = true; return { id: '00000000-0000-4000-8000-000000000601', name: '设备 OBS_PACS', calling_ae_title: 'OBS_PACS', source_ip: '10.0.0.8', status: 'pending' }; }
      if (path.endsWith('/test')) {
        if (state.hangRouterTest) return new Promise<never>(() => undefined);
        const id = path.split('/')[1];
        const existing = routeDestinations.find((entry) => entry.id === id);
        if (!existing) return null;
        const tested = { ...existing, status: 'online' as const, last_checked_at: '2026-08-21T02:30:00Z', last_success_at: '2026-08-21T02:30:00Z', last_latency_ms: 18 };
        routeDestinations = routeDestinations.map((entry) => entry.id === id ? tested : entry);
        return tested;
      }
      if (path === 'destinations') {
        const body = (args.body ?? {}) as Record<string, unknown>;
        const created: RouteDestination = {
          ...routeDestinations[0],
          id: '00000000-0000-4000-8000-000000000604',
          name: String(body.name),
          protocol: body.protocol === 'stow' ? 'stow' : 'dimse',
          enabled: body.enabled !== false,
          device_id: typeof body.device_id === 'string' ? body.device_id : null,
          device_name: body.device_id ? '已批准 CT' : null,
          device_status: body.device_id ? 'active' : null,
          host: typeof body.host === 'string' ? body.host : null,
          port: typeof body.port === 'number' ? body.port : null,
          called_ae_title: typeof body.called_ae_title === 'string' ? body.called_ae_title : null,
          calling_ae_title: typeof body.calling_ae_title === 'string' ? body.calling_ae_title : null,
          use_tls: body.use_tls === true,
          stow_url: typeof body.stow_url === 'string' ? body.stow_url : null,
          approval_status: 'pending', status: 'unknown',
        };
        routeDestinations = [...routeDestinations, created];
        return created;
      }
      if (path.startsWith('destinations/')) {
        const id = path.split('/')[1];
        const existing = routeDestinations.find((entry) => entry.id === id);
        if (!existing) return null;
        const body = (args.body ?? {}) as Record<string, unknown>;
        const linked = typeof body.device_id === 'string';
        const updated: RouteDestination = {
          ...existing,
          name: typeof body.name === 'string' ? body.name : existing.name,
          device_id: linked ? String(body.device_id) : null,
          device_name: linked ? '已批准 CT' : null,
          device_status: linked ? 'active' : null,
          host: linked ? '10.0.0.7' : existing.host,
          called_ae_title: linked ? 'CTROOM1' : existing.called_ae_title,
        };
        routeDestinations = routeDestinations.map((entry) => entry.id === id ? updated : entry);
        return updated;
      }
    }
    if (command === 'lifecycle_get') {
      const path = String(args.path ?? '');
      if (path === 'summary') return {
        hot_studies: 1482, cold_studies: 326, quarantine_studies: 4,
        hot_bytes: 812_645_359_104, cold_bytes: 2_481_435_648_000, quarantine_bytes: 4_294_967_296,
        active_legal_holds: 1, pending_purge_requests: 1,
      };
      if (path === 'policies') return [{
        id: '00000000-0000-4000-8000-000000000801', name: 'CT 一年后转冷', priority: 100,
        enabled: true, target_tier: 'cold', modalities: ['CT'], study_date_before: '2025-08-21',
        last_accessed_before: null, tag_matches: {}, minimum_study_bytes: null,
        minimum_storage_used_percent: 70, preview_current: true,
        last_preview_at: '2026-08-21T01:30:00Z', last_preview: { matched_studies: 128 },
        last_run_at: '2026-08-21T01:35:00Z',
      }];
      if (path === 'studies') return [{
        study_instance_uid: '1.2.840.113619.2.55.3.604688123.20260821', patient_name: '演示患者',
        patient_id: 'PACS-20260821', study_date: '2026-08-20', modalities: ['CT'],
        storage_tier: 'hot', last_accessed_at: '2026-08-21T02:10:00Z', storage_bytes: 536_870_912,
        legal_hold: false,
      }, {
        study_instance_uid: '1.2.840.113619.2.55.3.604688123.20250821', patient_name: '归档患者',
        patient_id: 'PACS-20250821', study_date: '2025-08-20', modalities: ['MR'],
        storage_tier: 'cold', last_accessed_at: '2026-07-11T08:20:00Z', storage_bytes: 1_073_741_824,
        legal_hold: true,
      }];
      if (path === 'holds') return [{
        id: '00000000-0000-4000-8000-000000000802', study_instance_uid: '1.2.840.113619.2.55.3.604688123.20250821',
        reason: '科研队列冻结', expires_at: null, created_at: '2026-08-01T01:00:00Z', released_at: null,
      }];
      if (path === 'purge-requests') return [{
        id: '00000000-0000-4000-8000-000000000803', study_instance_uid: '1.2.840.113619.2.55.3.604688123.20240821',
        reason: '隔离期满', status: 'pending', grace_until: null, grace_remaining_seconds: null,
        job_id: null, error_message: null, requested_at: '2026-08-21T01:10:00Z', approved_at: null, completed_at: null,
      }];
      if (path === 'events') return [{
        id: 81, study_instance_uid: '1.2.840.113619.2.55.3.604688123.20250821', action: 'move_to_cold',
        from_tier: 'hot', to_tier: 'cold', job_id: null, details: {}, created_at: '2026-08-20T05:30:00Z',
      }];
      if (path === 'jobs') return [{
        id: '00000000-0000-4000-8000-000000000804', status: 'succeeded',
        payload: { operation: 'move', study_instance_uid: '1.2.840.113619.2.55.3.604688123.20250821' },
        result: {}, progress_completed: 1, progress_total: 1, attempts: 1, error_message: null,
        created_at: '2026-08-20T05:30:00Z', completed_at: '2026-08-20T05:31:00Z',
      }];
    }
    throw new Error(`密码重置验收未模拟命令: ${command}`);
  };
  mockIPC(invokeHandler as Parameters<typeof mockIPC>[0]);
}
