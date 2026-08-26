-- Real-world reporting template baseline.
--
-- Source fields are derived from the public RSNA RadReport API.  We do not
-- copy the published HTML verbatim; the application stores a local,
-- Chinese-language field model and keeps provenance so that an institution
-- can review terminology before enabling a template for clinical use.

ALTER TABLE report_templates
    ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active',
    ADD COLUMN IF NOT EXISTS active_version INTEGER NOT NULL DEFAULT 1,
    ADD COLUMN IF NOT EXISTS revision INTEGER NOT NULL DEFAULT 1,
    ADD COLUMN IF NOT EXISTS source JSONB NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE report_templates
    DROP CONSTRAINT IF EXISTS report_templates_status_known;
ALTER TABLE report_templates
    ADD CONSTRAINT report_templates_status_known
    CHECK (status IN ('draft', 'active', 'archived'));

CREATE TABLE IF NOT EXISTS report_template_versions (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    template_fk     UUID NOT NULL REFERENCES report_templates(id) ON DELETE CASCADE,
    version         INTEGER NOT NULL,
    name            TEXT NOT NULL,
    modality        TEXT NOT NULL,
    body_part       TEXT,
    structure       JSONB NOT NULL,
    source          JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_by      BIGINT REFERENCES users(id) ON DELETE SET NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (template_fk, version)
);

CREATE INDEX IF NOT EXISTS report_template_versions_template_idx
    ON report_template_versions(template_fk, version DESC);

CREATE TABLE IF NOT EXISTS report_template_drafts (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    template_fk     UUID NOT NULL REFERENCES report_templates(id) ON DELETE CASCADE,
    base_version    INTEGER NOT NULL,
    name            TEXT NOT NULL,
    modality        TEXT NOT NULL,
    body_part       TEXT,
    structure       JSONB NOT NULL,
    source          JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_by      BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (template_fk, created_by)
);

CREATE TRIGGER report_template_drafts_set_updated_at BEFORE UPDATE ON report_template_drafts
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Replace the former demo checklists with a first clinical-grade baseline.
-- Values are intentionally explicit and editable: a local radiology service
-- must review the wording, requiredness and escalation policy before signing.
UPDATE report_templates SET
    version = 2,
    active_version = 2,
    revision = revision + 1,
    source = '{"organization":"RSNA RadReport","source_id":"50529","source_url":"https://api3.rsna.org/radreport/v1/templates/50529/details","license_url":"https://www.radreport.org/license.pdf","derived_from":"CT Brain","review_status":"needs_local_radiology_review"}'::jsonb,
    structure = '{
      "schema_version": 1,
      "sections": [
        {"id":"findings","title":"影像所见","fields":[
          {"id":"f1","kind":"text","label":"检查技术","required":true},
          {"id":"f2","kind":"text","label":"临床信息"},
          {"id":"f3","kind":"text","label":"对比检查"},
          {"id":"f4","kind":"choice","label":"脑实质及出血","options":[{"id":"normal","label":"未见急性梗死或出血"},{"id":"abnormal","label":"存在异常","expands":true}]},
          {"id":"f5","kind":"choice","label":"占位效应及中线","options":[{"id":"normal","label":"未见占位效应或中线移位"},{"id":"abnormal","label":"存在异常","expands":true}]},
          {"id":"f6","kind":"choice","label":"脑室及脑池","options":[{"id":"normal","label":"脑室及基底池通畅"},{"id":"abnormal","label":"存在异常","expands":true}]},
          {"id":"f7","kind":"choice","label":"骨窗","options":[{"id":"normal","label":"未见急性骨折"},{"id":"abnormal","label":"存在异常","expands":true}]},
          {"id":"f8","kind":"text","label":"鼻窦及乳突"},
          {"id":"f9","kind":"text","label":"眼眶"},
          {"id":"f10","kind":"text","label":"其他所见"}
        ]},
        {"id":"impression","title":"诊断意见","fields":[{"id":"i1","kind":"text","label":"诊断意见","required":true}]},
        {"id":"recommendation","title":"建议","fields":[{"id":"r1","kind":"text","label":"建议"}]}
      ]
    }'::jsonb
WHERE name = 'CT-头颅';

UPDATE report_templates SET
    version = 2,
    active_version = 2,
    revision = revision + 1,
    source = '{"organization":"RSNA RadReport","source_id":"50515","source_url":"https://api3.rsna.org/radreport/v1/templates/50515/details","license_url":"https://www.radreport.org/license.pdf","derived_from":"CT Chest wo Contrast","review_status":"needs_local_radiology_review"}'::jsonb,
    structure = '{
      "schema_version": 1,
      "sections": [
        {"id":"findings","title":"影像所见","fields":[
          {"id":"f1","kind":"text","label":"检查技术","required":true},
          {"id":"f2","kind":"text","label":"临床信息"},
          {"id":"f3","kind":"text","label":"对比检查"},
          {"id":"f4","kind":"text","label":"肺实质及气道"},
          {"id":"f5","kind":"text","label":"胸膜腔"},
          {"id":"f6","kind":"text","label":"心脏及心包"},
          {"id":"f7","kind":"text","label":"纵隔及肺门"},
          {"id":"f8","kind":"text","label":"胸部血管"},
          {"id":"f9","kind":"text","label":"骨性结构及胸壁"},
          {"id":"f10","kind":"text","label":"上腹部所见"},
          {"id":"f11","kind":"text","label":"其他所见"}
        ]},
        {"id":"impression","title":"诊断意见","fields":[{"id":"i1","kind":"text","label":"诊断意见","required":true}]},
        {"id":"recommendation","title":"建议","fields":[{"id":"r1","kind":"text","label":"建议"}]}
      ]
    }'::jsonb
WHERE name = 'CT-胸部';

UPDATE report_templates SET
    version = 2,
    active_version = 2,
    revision = revision + 1,
    source = '{"organization":"RSNA RadReport","source_id":"50122","source_url":"https://api3.rsna.org/radreport/v1/templates/50122/details","license_url":"https://www.radreport.org/license.pdf","derived_from":"CT Abdomen & Pelvis","review_status":"needs_local_radiology_review"}'::jsonb,
    structure = '{
      "schema_version": 1,
      "sections": [
        {"id":"findings","title":"影像所见","fields":[
          {"id":"f1","kind":"choice","label":"增强方式","required":true,"options":[{"id":"with","label":"静脉增强"},{"id":"without","label":"未增强"},{"id":"both","label":"平扫及增强"}]},
          {"id":"f2","kind":"text","label":"检查技术"},
          {"id":"f3","kind":"text","label":"临床信息"},
          {"id":"f4","kind":"text","label":"对比检查"},
          {"id":"f5","kind":"text","label":"肺底"},
          {"id":"f6","kind":"text","label":"肝脏"},
          {"id":"f7","kind":"choice","label":"胆囊","options":[{"id":"normal","label":"未见明显异常"},{"id":"absent","label":"胆囊切除术后"},{"id":"stones","label":"胆囊结石，无胆囊炎征象"},{"id":"abnormal","label":"存在异常","expands":true}]},
          {"id":"f8","kind":"text","label":"脾脏"},
          {"id":"f9","kind":"text","label":"胰腺"},
          {"id":"f10","kind":"text","label":"肾上腺"},
          {"id":"f11","kind":"text","label":"肾脏及输尿管"},
          {"id":"f12","kind":"text","label":"胃肠道"},
          {"id":"f13","kind":"choice","label":"阑尾","options":[{"id":"normal","label":"阑尾显示，未见异常"},{"id":"not_found","label":"未显示阑尾，右下腹未见炎症改变"},{"id":"appendectomy","label":"阑尾切除术后改变"},{"id":"abnormal","label":"存在异常","expands":true}]},
          {"id":"f14","kind":"text","label":"肠系膜及腹膜"},
          {"id":"f15","kind":"text","label":"淋巴结"},
          {"id":"f16","kind":"text","label":"盆腔脏器"},
          {"id":"f17","kind":"text","label":"骨性结构"},
          {"id":"f18","kind":"choice","label":"血管","options":[{"id":"normal","label":"未见动脉瘤或明显粥样硬化"},{"id":"atherosclerosis","label":"腹主动脉粥样硬化，无动脉瘤"},{"id":"abnormal","label":"存在异常","expands":true}]},
          {"id":"f19","kind":"text","label":"软组织及其他所见"}
        ]},
        {"id":"impression","title":"诊断意见","fields":[{"id":"i1","kind":"text","label":"诊断意见","required":true}]},
        {"id":"recommendation","title":"建议","fields":[{"id":"r1","kind":"text","label":"建议"}]}
      ]
    }'::jsonb
WHERE name = 'CT-腹部';

UPDATE report_templates SET
    version = 2,
    active_version = 2,
    revision = revision + 1,
    source = '{"organization":"RSNA RadReport","source_id":"50648","source_url":"https://api3.rsna.org/radreport/v1/templates/50648/details","license_url":"https://www.radreport.org/license.pdf","derived_from":"MR Brain W/O Contrast","review_status":"needs_local_radiology_review"}'::jsonb,
    structure = '{
      "schema_version": 1,
      "sections": [
        {"id":"findings","title":"影像所见","fields":[
          {"id":"f1","kind":"text","label":"临床信息"},
          {"id":"f2","kind":"text","label":"对比检查"},
          {"id":"f3","kind":"choice","label":"脑实质、梗死及出血","options":[{"id":"normal","label":"未见急性梗死或出血，未见占位效应或疝"},{"id":"abnormal","label":"存在异常","expands":true}]},
          {"id":"f4","kind":"choice","label":"脑白质","options":[{"id":"normal","label":"脑白质信号符合年龄"},{"id":"mild","label":"轻度慢性小血管缺血性改变"},{"id":"moderate","label":"中度慢性小血管缺血性改变"},{"id":"severe","label":"重度慢性小血管缺血性改变"}]},
          {"id":"f5","kind":"text","label":"脑室及脑外间隙"},
          {"id":"f6","kind":"choice","label":"颅内血管流空","options":[{"id":"intact","label":"完整"},{"id":"limited","label":"显示欠佳"},{"id":"abnormal","label":"存在异常","expands":true}]},
          {"id":"f7","kind":"text","label":"颅外结构"}
        ]},
        {"id":"impression","title":"诊断意见","fields":[{"id":"i1","kind":"text","label":"诊断意见","required":true}]},
        {"id":"recommendation","title":"建议","fields":[{"id":"r1","kind":"text","label":"建议"}]}
      ]
    }'::jsonb
WHERE name = 'MR-头颅';

UPDATE report_templates SET
    version = 2,
    active_version = 2,
    revision = revision + 1,
    source = '{"organization":"RSNA RadReport","source_id":"144","source_url":"https://api3.rsna.org/radreport/v1/templates/144/details","license_url":"https://www.radreport.org/license.pdf","derived_from":"Chest Xray - 2 Views","review_status":"needs_local_radiology_review"}'::jsonb,
    structure = '{
      "schema_version": 1,
      "sections": [
        {"id":"findings","title":"影像所见","fields":[
          {"id":"f1","kind":"text","label":"临床信息"},
          {"id":"f2","kind":"text","label":"对比检查"},
          {"id":"f3","kind":"choice","label":"肺野","options":[{"id":"clear","label":"肺野清晰"},{"id":"atelectasis","label":"基底部不张改变","expands":true},{"id":"effusion","label":"胸腔积液伴邻近不张","expands":true},{"id":"edema","label":"肺水肿表现","expands":true},{"id":"consolidation","label":"多灶性实变","expands":true}]},
          {"id":"f4","kind":"choice","label":"心影","options":[{"id":"normal","label":"心影大小正常"},{"id":"mild","label":"轻度增大"},{"id":"moderate","label":"中度增大"},{"id":"severe","label":"明显增大"}]},
          {"id":"f5","kind":"choice","label":"纵隔及主动脉","options":[{"id":"normal","label":"纵隔未见异常"},{"id":"atherosclerosis","label":"主动脉粥样硬化钙化"},{"id":"tortuous","label":"主动脉迂曲"},{"id":"abnormal","label":"存在异常","expands":true}]},
          {"id":"f6","kind":"text","label":"胸膜及膈肌"},
          {"id":"f7","kind":"text","label":"骨性结构"},
          {"id":"f8","kind":"text","label":"管线及其他所见"}
        ]},
        {"id":"impression","title":"诊断意见","fields":[{"id":"i1","kind":"choice","label":"诊断意见","required":true,"options":[{"id":"normal","label":"未见活动性病变"},{"id":"cardiomegaly","label":"心影增大"},{"id":"edema","label":"心源性肺水肿"},{"id":"atelectasis","label":"肺不张"},{"id":"congestion","label":"肺血管充血"},{"id":"custom","label":"自定义","expands":true}]}]},
        {"id":"recommendation","title":"建议","fields":[{"id":"r1","kind":"text","label":"建议"}]}
      ]
    }'::jsonb
WHERE name = 'DR-胸部';

-- Every existing template gets an immutable baseline version.  Historical
-- reports continue to use diagnostic_reports.template_payload snapshots.
INSERT INTO report_template_versions
    (template_fk, version, name, modality, body_part, structure, source)
SELECT id, version, name, modality, body_part, structure, source
FROM report_templates t
WHERE NOT EXISTS (
    SELECT 1 FROM report_template_versions v
    WHERE v.template_fk = t.id AND v.version = t.version
);

