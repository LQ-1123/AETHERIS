import { mockIPC, mockWindows } from '@tauri-apps/api/mocks';
import type { InstitutionLlmSettings, InstitutionLlmUpdate, ReportTemplate, RouteDestination, StructuredPayload } from './types';

export interface PasswordResetAcceptanceState {
  calls: Array<{ command: string; args: Record<string, unknown> }>;
  approved: boolean;
  reviewRequired: boolean;
  institutionLlm: InstitutionLlmSettings;
  hangRouterTest: boolean;
}

declare global {
  interface Window {
    __passwordResetAcceptance?: PasswordResetAcceptanceState;
  }
}

export function installPasswordResetAcceptanceMock(): void {
  const templateAcceptance = new URLSearchParams(window.location.search).get('templateAcceptance') === '1';
  const state: PasswordResetAcceptanceState = {
    calls: [],
    approved: false,
    reviewRequired: false,
    institutionLlm: {
      enabled: false,
      provider: 'openai_compatible',
      base_url: null,
      model: null,
      api_key_configured: false,
      api_key_hint: null,
    },
    hangRouterTest: false,
  };
  let adopted = false;
  let routeDestinations: RouteDestination[] = [{
    id: '00000000-0000-4000-8000-000000000602', institution_id: 1, name: '院内归档', device_id: null, device_name: null, device_status: null,
    protocol: 'dimse' as const, enabled: true, approval_status: 'approved' as const, approved_at: '2026-08-19T01:00:00Z', host: '10.0.0.9', port: 11112,
    called_ae_title: 'ARCHIVE', calling_ae_title: 'REMOTE_PACS', use_tls: false, stow_url: null, has_auth_token: false, has_ca_certificate: false,
    status: 'unknown' as const, last_checked_at: null, last_success_at: null, last_latency_ms: null, last_error: null, created_at: '2026-08-19T01:00:00Z', updated_at: '2026-08-19T01:00:00Z',
  }];
  const reportTemplateStructure: ReportTemplate['structure'] = {
    schema_version: 1,
    sections: [
      { id: 'findings', title: '影像所见', fields: [
        { id: 'f1', kind: 'text', label: '检查技术', required: true },
        { id: 'f2', kind: 'text', label: '临床信息' },
        { id: 'f3', kind: 'text', label: '对比检查' },
        { id: 'f4', kind: 'choice', label: '肺实质及气道', options: [
          { id: 'normal', label: '肺实质及气道未见明显异常' },
          { id: 'nodule', label: '肺结节', expands: true },
          { id: 'ground_glass', label: '磨玻璃影', expands: true },
          { id: 'consolidation', label: '实变', expands: true },
          { id: 'emphysema', label: '肺气肿', expands: true },
          { id: 'abnormal', label: '其他异常', expands: true },
        ] },
        { id: 'f5', kind: 'choice', label: '胸膜腔', options: [
          { id: 'normal', label: '胸膜腔未见明显异常' },
          { id: 'effusion', label: '胸腔积液', expands: true },
          { id: 'pneumothorax', label: '气胸', expands: true },
          { id: 'thickening', label: '胸膜增厚', expands: true },
          { id: 'abnormal', label: '其他异常', expands: true },
        ] },
        { id: 'f6', kind: 'choice', label: '心脏及心包', options: [
          { id: 'normal', label: '心脏及心包未见明显异常' },
          { id: 'cardiomegaly', label: '心影增大', expands: true },
          { id: 'pericardial_effusion', label: '心包积液', expands: true },
          { id: 'coronary_calcification', label: '冠状动脉钙化', expands: true },
          { id: 'abnormal', label: '其他异常', expands: true },
        ] },
        { id: 'f7', kind: 'choice', label: '纵隔及肺门', options: [
          { id: 'normal', label: '纵隔及肺门未见明显异常' },
          { id: 'lymphadenopathy', label: '淋巴结增大', expands: true },
          { id: 'mass', label: '纵隔或肺门占位', expands: true },
          { id: 'limited', label: '显示受限', expands: true },
          { id: 'abnormal', label: '其他异常', expands: true },
        ] },
      ] },
      { id: 'impression', title: '诊断意见', fields: [
        { id: 'i1', kind: 'text', label: '诊断意见', required: true },
      ] },
      { id: 'recommendation', title: '建议', fields: [{ id: 'r1', kind: 'text', label: '建议' }] },
    ],
  };
  const acceptanceStructure = (
    techniqueLabel: string,
    findings: Array<[label: string, abnormal: string]>,
  ): ReportTemplate['structure'] => ({
    schema_version: 1,
    sections: [
      { id: 'findings', title: '影像所见', fields: [
        { id: 'f1', kind: 'text', label: techniqueLabel, required: true },
        { id: 'f2', kind: 'text', label: '临床信息' },
        { id: 'f3', kind: 'text', label: '对比检查' },
        ...findings.map(([label, abnormal], index) => ({
          id: `f${index + 4}`,
          kind: 'choice' as const,
          label,
          options: [
            { id: 'normal', label: `${label}未见明显异常` },
            { id: 'abnormal', label: abnormal, expands: true },
            { id: 'other', label: '其他异常', expands: true },
          ],
        })),
      ] },
      { id: 'impression', title: '诊断意见', fields: [
        { id: 'i1', kind: 'text', label: '诊断意见', required: true },
      ] },
      { id: 'recommendation', title: '建议', fields: [{ id: 'r1', kind: 'text', label: '建议' }] },
    ],
  });
  const acceptanceTemplate = (
    id: string,
    name: string,
    modality: string,
    bodyPart: string,
    sourceId: string,
    derivedFrom: string,
    findings: Array<[label: string, abnormal: string]>,
    version = 1,
  ): ReportTemplate => ({
    id, name, modality, body_part: bodyPart, version,
    structure: acceptanceStructure(modality === 'MR' ? '检查序列及技术' : '检查技术', findings),
    builtin: true, status: 'active', active_version: version, revision: version, draft_exists: false,
    source: {
      organization: 'RSNA RadReport', source_id: sourceId, derived_from: derivedFrom,
      source_url: `https://api3.rsna.org/radreport/v1/templates/${sourceId}/details`,
      license_url: 'https://www.radreport.org/license.pdf', review_status: 'needs_local_radiology_review',
      selection_design: 'explicit_no_default', selection_version: 1,
    },
  });
  let reportTemplates: ReportTemplate[] = [{
    id: '00000000-0000-4000-8000-000000000901', name: 'CT-胸部', modality: 'CT', body_part: 'chest',
    version: 3, structure: reportTemplateStructure, builtin: true, status: 'active', active_version: 3,
    revision: 3, draft_exists: false,
    source: {
      organization: 'RSNA RadReport', source_id: '50515', derived_from: 'CT Chest wo Contrast',
      source_url: 'https://api3.rsna.org/radreport/v1/templates/50515/details',
      license_url: 'https://www.radreport.org/license.pdf', review_status: 'needs_local_radiology_review',
      selection_design: 'explicit_no_default', selection_version: 1,
    },
  }, {
    id: '00000000-0000-4000-8000-000000000902', name: 'DR-胸部', modality: 'DR', body_part: 'chest',
    version: 3, structure: reportTemplateStructure, builtin: true, status: 'active', active_version: 3,
    revision: 3, draft_exists: false,
    source: {
      organization: 'RSNA RadReport', source_id: '144', derived_from: 'Chest Xray - 2 Views',
      source_url: 'https://api3.rsna.org/radreport/v1/templates/144/details',
      license_url: 'https://www.radreport.org/license.pdf', review_status: 'needs_local_radiology_review',
      selection_design: 'explicit_no_default', selection_version: 1,
    },
  },
  acceptanceTemplate('00000000-0000-4000-8000-000000000903', 'CT-头颅', 'CT', 'head', '50529', 'CT Brain', [
    ['脑实质及出血', '存在梗死或出血'], ['占位效应及中线', '存在占位效应'], ['脑室及脑池', '存在异常'],
  ], 3),
  acceptanceTemplate('00000000-0000-4000-8000-000000000904', 'CT-腹部', 'CT', 'abdomen', '50122', 'CT Abdomen & Pelvis', [
    ['肝胆胰脾', '存在异常'], ['肾脏及输尿管', '存在异常'], ['胃肠道及腹膜', '存在异常'],
  ], 3),
  acceptanceTemplate('00000000-0000-4000-8000-000000000905', 'MR-头颅', 'MR', 'head', '50648', 'MR Brain W/O Contrast', [
    ['脑实质', '存在异常信号'], ['脑室及脑外间隙', '存在异常'], ['颅外结构', '存在异常'],
  ], 3),
  acceptanceTemplate('00000000-0000-4000-8000-000000000906', 'CT-颈椎', 'CT', 'cervical_spine', '50584', 'CT Cervical Spine WO Contrast', [
    ['骨性结构及排列', '骨折或脱位'], ['椎间盘及椎间隙', '椎间盘突出或膨出'], ['椎管及神经孔', '椎管或神经孔狭窄'], ['椎旁软组织', '软组织肿胀或积液'],
  ]),
  acceptanceTemplate('00000000-0000-4000-8000-000000000907', 'CT-鼻窦', 'CT', 'sinuses', '50614', 'CT Sinus', [
    ['各组鼻窦', '黏膜增厚或窦腔混浊'], ['窦口鼻道复合体', '引流通道阻塞'], ['鼻腔及鼻中隔', '鼻中隔偏曲或骨棘'],
  ]),
  acceptanceTemplate('00000000-0000-4000-8000-000000000908', 'CT-泌尿系结石', 'CT', 'urinary_tract', '221', 'CT Renal Stones', [
    ['双肾结石', '单发或多发结石'], ['输尿管及梗阻', '输尿管结石或积水'], ['膀胱', '膀胱结石或壁增厚'],
  ]),
  acceptanceTemplate('00000000-0000-4000-8000-000000000909', 'MR-颈椎', 'MR', 'cervical_spine', '50890', 'MRI Cervical Spine', [
    ['脊髓', '脊髓异常信号或受压'], ['椎间盘', '椎间盘膨出或突出'], ['椎管及神经孔', '椎管或神经孔狭窄'],
  ]),
  acceptanceTemplate('00000000-0000-4000-8000-000000000910', 'MR-腰椎', 'MR', 'lumbar_spine', '50592', 'MR Lumbar Spine', [
    ['椎体及骨髓信号', '异常骨髓信号'], ['椎间盘', '椎间盘膨出或突出'], ['椎管及神经孔', '椎管或神经孔狭窄'],
  ]),
  acceptanceTemplate('00000000-0000-4000-8000-000000000912', 'MR-膝关节', 'MR', 'knee', '303', 'MR Right Knee', [
    ['半月板', '半月板异常'], ['韧带', '韧带损伤'], ['骨性结构及软骨', '骨软骨损伤'],
  ]),
  acceptanceTemplate('00000000-0000-4000-8000-000000000913', 'DR-腹部', 'DR', 'abdomen', '99', 'Abdomen Xray', [
    ['肠气分布', '肠梗阻或肠麻痹'], ['异常钙化', '存在异常钙化或结石'], ['腹腔游离气体', '可疑或明确游离气体'],
  ]),
  acceptanceTemplate('00000000-0000-4000-8000-000000000914', 'DR-骨盆', 'DR', 'pelvis', '224', 'Pelvis', [
    ['骨盆环及髋关节', '骨折或脱位'], ['骨质及关节间隙', '退行性或骨性病变'], ['骶髂关节及耻骨联合', '存在异常'],
  ]),
  acceptanceTemplate('00000000-0000-4000-8000-000000000915', 'DR-肩关节', 'DR', 'shoulder', '50023', 'Shoulder Radiographs', [
    ['盂肱关节', '脱位或退行性改变'], ['肩锁关节', '分离或退行性改变'], ['骨性结构', '骨折或骨性病变'],
  ]),
  acceptanceTemplate('00000000-0000-4000-8000-000000000916', 'DR-踝关节', 'DR', 'ankle', '142', 'Ankle Xray', [
    ['骨性结构', '骨折或脱位'], ['骨质', '骨量减少或局部硬化'], ['踝关节', '关节或软组织异常'],
  ], 2),
  acceptanceTemplate('00000000-0000-4000-8000-000000000917', 'CT-腰椎', 'CT', 'lumbar_spine', '50585', 'CT Lumbar Spine WO Contrast', [
    ['椎体编号及排列', '椎体编号或排列异常'], ['骨性结构', '骨折或骨性病变'], ['椎间盘及椎间隙', '椎间隙变窄或椎间盘异常'], ['椎管及神经孔', '椎管或神经孔狭窄'],
  ]),
  acceptanceTemplate('00000000-0000-4000-8000-000000000918', 'CT-膝关节', 'CT', 'knee', '50833', 'CT Knee', [
    ['骨性结构', '存在骨折'], ['对位及关节间隙', '对位异常或退行性改变'], ['关节积液', '存在积液或脂血平面'], ['软组织', '存在软组织异常'],
  ]),
  acceptanceTemplate('00000000-0000-4000-8000-000000000919', 'MR-髋关节', 'MR', 'hip', '55', 'MR Hip', [
    ['对位及撞击形态', '存在撞击形态或发育异常'], ['盂唇及关节软骨', '盂唇或软骨异常'], ['肌肉及肌腱', '肌肉、肌腱或附着点异常'], ['骨性结构及骨髓', '骨折或骨髓异常'],
  ]),
  acceptanceTemplate('00000000-0000-4000-8000-000000000920', 'MR-腕关节', 'MR', 'wrist', '73', 'MR Wrist', [
    ['对位及尺骨变异', '存在对位或尺骨变异'], ['腕骨间韧带及三角纤维软骨', '韧带或三角纤维软骨异常'], ['伸屈肌腱', '肌腱或腕管异常'], ['骨性结构', '骨折或骨性病变'],
  ]),
  acceptanceTemplate('00000000-0000-4000-8000-000000000921', 'MR-踝关节', 'MR', 'ankle', '41', 'MR Ankle', [
    ['对位及骨性结构', '对位、骨髓或骨性异常'], ['内侧肌腱及韧带', '内侧肌腱或韧带异常'], ['外侧肌腱及韧带', '外侧肌腱或韧带异常'], ['关节及软骨', '积液或骨软骨损伤'],
  ]),
  acceptanceTemplate('00000000-0000-4000-8000-000000000922', 'MR-胸椎', 'MR', 'thoracic_spine', '50594', 'MR Thoracic Spine', [
    ['脊髓', '脊髓异常信号或受压'], ['椎体及骨髓', '骨折或骨髓异常'], ['椎间盘', '椎间盘膨出或突出'], ['椎管及神经孔', '椎管或神经孔狭窄'],
  ]),
  acceptanceTemplate('00000000-0000-4000-8000-000000000923', 'DR-腰椎', 'DR', 'lumbar_spine', '156', 'Lumbar Spine Xray', [
    ['椎体数目及排列', '椎体数目或排列异常'], ['椎体', '骨折或骨性病变'], ['椎间隙', '椎间隙变窄或其他异常'], ['软组织', '异常钙化或其他异常'],
  ]),
  acceptanceTemplate('00000000-0000-4000-8000-000000000924', 'DR-膝关节', 'DR', 'knee', '152', 'Knee Xray - Normal', [
    ['骨性结构', '骨折或骨性病变'], ['关节对位', '脱位或对位异常'], ['关节间隙', '退行性或侵蚀性改变'], ['软组织及积液', '积液或软组织肿胀'],
  ]),
  acceptanceTemplate('00000000-0000-4000-8000-000000000925', 'DR-腕关节', 'DR', 'wrist', '157', 'Wrist Xray', [
    ['骨性结构', '骨折或骨性病变'], ['关节对位及腕骨间隙', '脱位或腕骨不稳'], ['关节间隙', '退行性或侵蚀性改变'], ['软组织', '肿胀或异物'],
  ]),
  acceptanceTemplate('00000000-0000-4000-8000-000000000926', 'DR-足部', 'DR', 'foot', '148', 'Foot Xray - Normal', [
    ['骨性结构', '骨折或骨性病变'], ['关节对位', '脱位或对位异常'], ['关节间隙', '退行性或侵蚀性改变'], ['软组织', '肿胀或异物'],
  ])];
  let reportPayload: StructuredPayload = {
    template_id: reportTemplates[0].id,
    template_version: 3,
    structure: reportTemplateStructure,
    values: {
      'findings.f1': '胸部 CT 平扫，薄层重建。',
      'findings.f2': '咳嗽 2 周。',
      'findings.f4': { choice: 'nodule', description: '右肺上叶见 6 mm 实性结节。' },
      'findings.f5': { choice: 'normal' },
      'findings.f6': { choice: 'normal' },
      'findings.f7': { choice: 'normal' },
      'impression.i1': '右肺上叶 6 mm 实性结节，建议结合风险因素随访。',
      'recommendation.r1': '建议依据本机构肺结节随访规范处理。',
    },
  };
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
    if (command === 'list_admin_report_templates') return reportTemplates;
    if (command === 'list_admin_report_template_versions') return [{
      id: '00000000-0000-4000-8000-000000000911', template_id: String(args.templateId), version: 3,
      name: reportTemplates.find((item) => item.id === args.templateId)?.name ?? 'CT-胸部', modality: 'CT',
      body_part: 'chest', structure: reportTemplateStructure,
      source: reportTemplates[0].source ?? {}, created_by: null, created_at: '2026-08-22T00:00:00Z',
    }];
    if (command === 'save_admin_report_template') {
      reportTemplates = reportTemplates.map((item) => item.id === args.templateId
        ? { ...item, name: String(args.name), body_part: args.bodyPart == null ? null : String(args.bodyPart), structure: args.structure as ReportTemplate['structure'], draft_exists: true }
        : item);
      return reportTemplates.find((item) => item.id === args.templateId);
    }
    if (command === 'create_admin_report_template') {
      const created: ReportTemplate = {
        id: `00000000-0000-4000-8000-0000000009${reportTemplates.length + 20}`,
        name: String(args.name ?? '新建模板'),
        modality: String(args.modality ?? 'CT'),
        body_part: args.bodyPart == null ? null : String(args.bodyPart),
        version: 1,
        active_version: 1,
        status: 'draft',
        builtin: false,
        draft_exists: true,
        structure: (args.structure ?? reportTemplateStructure) as ReportTemplate['structure'],
        source: (args.source ?? {}) as Record<string, unknown>,
      };
      reportTemplates = [created, ...reportTemplates];
      return created;
    }
    if (command === 'publish_admin_report_template') {
      reportTemplates = reportTemplates.map((item) => item.id === args.templateId
        ? { ...item, version: item.version + 1, active_version: item.version + 1, draft_exists: false }
        : item);
      return reportTemplates.find((item) => item.id === args.templateId);
    }
    if (command === 'archive_admin_report_template') {
      reportTemplates = reportTemplates.map((item) => item.id === args.templateId ? { ...item, status: 'archived' } : item);
      return null;
    }
    if (command === 'get_report_context') return {
      studyUid: '1.2.840.113619.2.55.3.604688123.20260822', seriesUid: '1.2.840.113619.2.55.3.604688123.1',
      modality: 'CT', patientName: '演示患者', patientId: 'DEMO-20260822', patientSex: 'M', patientBirthDate: '19780101',
      studyDate: '20260822', studyDescription: '胸部 CT 平扫', seriesDescription: '胸部薄层', institutionName: '中心医院',
      user: { id: 8, role: 'radiologist', displayName: '李医生', username: 'doctor.li' },
    };
    if (command === 'list_report_templates') return reportTemplates.filter((item) => item.modality === args.modality && item.status === 'active');
    if (command === 'exam_request_for_study') return {
      id: '00000000-0000-4000-8000-000000000921', institution_id: 1, patient_id: 'DEMO-20260822', issuer_of_patient_id: null,
      patient_name: '演示患者', patient_birth_date: '1978-01-01', patient_sex: 'M', modality: 'CT', body_part: '胸部', request_type: '平扫',
      clinical_indication: '咳嗽 2 周，无发热。', scheduled_at: null, requested_by: 8, requested_by_name: '李医生', study_uid: '1.2.840.113619.2.55.3.604688123.20260822',
      status: 'in_progress', revision: 1, created_at: '2026-08-22T00:00:00Z', updated_at: '2026-08-22T00:00:00Z',
    };
    if (command === 'list_reports') return [{
      id: '00000000-0000-4000-8000-000000000922', study_uid: '1.2.840.113619.2.55.3.604688123.20260822',
      author_id: 8, author_name: '李医生', reviewer_id: null, reviewer_name: null, status: 'draft',
      findings: '结构化所见', impression: '结构化意见', recommendation: '随访建议', revision: 1,
      access_incomplete: false, is_positive: templateAcceptance ? false : true, template_payload: templateAcceptance ? null : reportPayload, submitted_at: null, reviewed_at: null,
      review_comment: null, reviewer_modified: false, review_required: true, can_review: false,
      created_at: '2026-08-22T00:00:00Z', updated_at: '2026-08-22T00:00:00Z',
    }];
    if (command === 'update_report_draft') {
      if (args.templatePayload && typeof args.templatePayload === 'object') reportPayload = args.templatePayload as StructuredPayload;
      return {
        id: '00000000-0000-4000-8000-000000000922', study_uid: '1.2.840.113619.2.55.3.604688123.20260822',
        author_id: 8, author_name: '李医生', reviewer_id: null, reviewer_name: null, status: 'draft',
        findings: String(args.findings ?? '结构化所见'), impression: String(args.impression ?? '结构化意见'), recommendation: args.recommendation == null ? null : String(args.recommendation), revision: 2,
        access_incomplete: false, is_positive: Boolean(args.isPositive), template_payload: reportPayload,
        submitted_at: null, reviewed_at: null, review_comment: null, reviewer_modified: false, review_required: true, can_review: false,
        created_at: '2026-08-22T00:00:00Z', updated_at: '2026-08-22T00:00:00Z',
      };
    }
    if (command === 'generate_report_ai_draft') return {
      run_id: '00000000-0000-4000-8000-000000000990', provider: 'mock', model_version: 'acceptance-model', prompt_version: 'report-narrative-zh-v1',
      findings: '胸部 CT 平扫，薄层重建。右肺上叶见约 6 mm 实性结节。胸膜腔、心脏及心包、纵隔及肺门未见明显异常。',
      impression: '右肺上叶小结节，建议结合临床危险因素及既往检查随访。',
      recommendation: '建议按本机构肺结节随访规范定期复查。',
    };
    if (command === 'apply_report_ai_draft') return null;
    if (command === 'list_report_review_events' || command === 'list_report_versions') return [];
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
    if (command === 'list_all_user_device_grants') {
      return { '8': ['00000000-0000-4000-8000-000000000603'] };
    }
    if (command === 'list_user_permissions') return [];
    if (command === 'list_all_user_permissions') return { '1': [], '8': [] };
    if (command === 'revoke_user_sessions') return null;
    if (command === 'update_device') {
      return {
        id: String(args.deviceId),
        name: String(args.name),
        calling_ae_title: String(args.callingAeTitle ?? 'CTROOM1'),
        source_ip: String(args.sourceIp),
        modality_hint: args.modalityHint == null ? null : String(args.modalityHint),
        status: 'active',
        is_retrieval_source: false,
        retrieval_port: null,
        retrieval_use_tls: false,
        approved_at: '2026-08-19T01:00:00Z',
        linked_series_count: 46,
      };
    }
    if (command === 'delete_device') return null;
    if (command === 'get_admin_overview') {
      return {
        counts: {
          pending_devices: adopted ? 1 : 0,
          active_devices: 1,
          disabled_devices: 0,
          retrieval_sources: 0,
          total_users: 2,
          active_users: 2,
          pending_password_resets: state.approved ? 0 : 1,
          unattributed_series: 0,
          today_studies: 18,
          pending_routes: 0,
          online_routes: 1,
          dead_letter_deliveries: 0,
          failed_retrieval_jobs: 0,
          failed_transform_jobs: 0,
          pending_purge_requests: 1,
        },
        storage_used_percent: 64.5,
        storage_total_bytes: 4_000_000_000_000,
        storage_available_bytes: 1_420_000_000_000,
        local_node: { ae_title: 'REMOTE_PACS', listen_host: '127.0.0.1', listen_port: 11113 },
      };
    }
    if (command === 'list_audit_logs') {
      return {
        items: [{
          id: 901,
          occurred_at: '2026-08-21T03:00:00Z',
          user_id: 1,
          username: 'admin.wang',
          action: 'device_approved',
          outcome: 'success',
          patient_id: null,
          study_instance_uid: null,
          series_instance_uid: null,
          sop_instance_uid: null,
          client_ip: '127.0.0.1',
          detail: { device_name: '已批准 CT' },
        }],
        total: 1,
      };
    }
    if (command === 'service_accounts_get') {
      return [{
        id: '00000000-0000-4000-8000-000000000a01',
        institution_id: 1,
        name: 'RIS-Gateway',
        scopes: ['search', 'read'],
        is_active: true,
        expires_at: null,
        created_at: '2026-08-01T00:00:00Z',
        last_used_at: '2026-08-21T02:00:00Z',
      }];
    }
    if (command === 'service_accounts_write') {
      const body = (args.body ?? {}) as Record<string, unknown>;
      return {
        account: {
          id: '00000000-0000-4000-8000-000000000a02',
          institution_id: 1,
          name: String(body.name ?? 'AI-Integration'),
          scopes: (body.scopes ?? ['read']) as string[],
          is_active: true,
          expires_at: null,
          created_at: '2026-08-21T03:00:00Z',
          last_used_at: null,
        },
        key_id: 'aeth_mock',
        api_key: 'aeth_mock_secret_key_for_acceptance_only',
      };
    }
    if (command === 'service_accounts_delete') return null;
    if (command === 'test_institution_llm') {
      return { ok: true, latency_ms: 42, model: String((args.llm as Record<string, unknown> | undefined)?.model ?? 'example-model'), message: 'HTTP 200 OK' };
    }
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
      return { review_required: state.reviewRequired, llm: state.institutionLlm };
    }
    if (command === 'update_institution_settings') {
      state.reviewRequired = Boolean(args.reviewRequired);
      const update = args.llm as Partial<InstitutionLlmSettings & InstitutionLlmUpdate> | null | undefined;
      if (update) {
        state.institutionLlm = {
          ...state.institutionLlm,
          enabled: Boolean(update.enabled),
          provider: String(update.provider ?? state.institutionLlm.provider),
          base_url: update.base_url == null ? null : String(update.base_url),
          model: update.model == null ? null : String(update.model),
          api_key_configured: Boolean(update.api_key) || (state.institutionLlm.api_key_configured && !update.clear_api_key),
          api_key_hint: update.api_key ? `末四位 ${String(update.api_key).slice(-4)}` : (update.clear_api_key ? null : state.institutionLlm.api_key_hint),
        };
      }
      return { review_required: state.reviewRequired, llm: state.institutionLlm };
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
      if (path === 'rules') return [];
      if (path.startsWith('deliveries')) return [];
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
      if (path.startsWith('studies')) return [{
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
