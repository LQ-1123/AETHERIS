-- Faster, explicit report entry for the real-world template baseline.
--
-- Common organ and observation fields become choices.  No value is selected
-- by default: the radiologist must explicitly confirm a normal, abnormal or
-- limited finding.  Abnormal choices may carry a free-text description.

WITH option_map(template_name, field_id, options) AS (
    VALUES
    ('CT-头颅', 'f8', '[
      {"id":"normal","label":"鼻窦及乳突未见明显异常"},
      {"id":"mucosal_thickening","label":"鼻窦黏膜增厚","expands":true},
      {"id":"fluid","label":"鼻窦或乳突积液","expands":true},
      {"id":"limited","label":"显示受限","expands":true},
      {"id":"abnormal","label":"其他异常","expands":true}
    ]'::jsonb),
    ('CT-头颅', 'f9', '[
      {"id":"normal","label":"眼眶未见明显异常"},
      {"id":"postoperative","label":"术后改变","expands":true},
      {"id":"limited","label":"显示受限","expands":true},
      {"id":"abnormal","label":"存在异常","expands":true}
    ]'::jsonb),

    ('CT-胸部', 'f4', '[
      {"id":"normal","label":"肺实质及气道未见明显异常"},
      {"id":"nodule","label":"肺结节","expands":true},
      {"id":"ground_glass","label":"磨玻璃影","expands":true},
      {"id":"consolidation","label":"实变","expands":true},
      {"id":"emphysema","label":"肺气肿","expands":true},
      {"id":"abnormal","label":"其他异常","expands":true}
    ]'::jsonb),
    ('CT-胸部', 'f5', '[
      {"id":"normal","label":"胸膜腔未见明显异常"},
      {"id":"effusion","label":"胸腔积液","expands":true},
      {"id":"pneumothorax","label":"气胸","expands":true},
      {"id":"thickening","label":"胸膜增厚","expands":true},
      {"id":"abnormal","label":"其他异常","expands":true}
    ]'::jsonb),
    ('CT-胸部', 'f6', '[
      {"id":"normal","label":"心脏及心包未见明显异常"},
      {"id":"cardiomegaly","label":"心影增大","expands":true},
      {"id":"pericardial_effusion","label":"心包积液","expands":true},
      {"id":"coronary_calcification","label":"冠状动脉钙化","expands":true},
      {"id":"abnormal","label":"其他异常","expands":true}
    ]'::jsonb),
    ('CT-胸部', 'f7', '[
      {"id":"normal","label":"纵隔及肺门未见明显异常"},
      {"id":"lymphadenopathy","label":"淋巴结增大","expands":true},
      {"id":"mass","label":"纵隔或肺门占位","expands":true},
      {"id":"limited","label":"显示受限","expands":true},
      {"id":"abnormal","label":"其他异常","expands":true}
    ]'::jsonb),
    ('CT-胸部', 'f8', '[
      {"id":"normal","label":"胸部血管未见明显异常"},
      {"id":"atherosclerosis","label":"主动脉粥样硬化","expands":true},
      {"id":"aortic_dilation","label":"主动脉扩张","expands":true},
      {"id":"pulmonary_artery_dilation","label":"肺动脉扩张","expands":true},
      {"id":"abnormal","label":"其他异常","expands":true}
    ]'::jsonb),
    ('CT-胸部', 'f9', '[
      {"id":"normal","label":"骨性结构及胸壁未见明显异常"},
      {"id":"degenerative","label":"退行性改变","expands":true},
      {"id":"fracture","label":"骨折","expands":true},
      {"id":"lesion","label":"骨性或胸壁病变","expands":true},
      {"id":"abnormal","label":"其他异常","expands":true}
    ]'::jsonb),
    ('CT-胸部', 'f10', '[
      {"id":"normal","label":"所示上腹部未见明显异常"},
      {"id":"limited","label":"显示受限","expands":true},
      {"id":"abnormal","label":"存在异常","expands":true}
    ]'::jsonb),

    ('CT-腹部', 'f5', '[
      {"id":"normal","label":"肺底未见明显异常"},
      {"id":"atelectasis","label":"肺底不张","expands":true},
      {"id":"effusion","label":"胸腔积液","expands":true},
      {"id":"nodule","label":"肺底结节","expands":true},
      {"id":"abnormal","label":"其他异常","expands":true}
    ]'::jsonb),
    ('CT-腹部', 'f6', '[
      {"id":"normal","label":"肝脏未见明显异常"},
      {"id":"steatosis","label":"脂肪肝"},
      {"id":"cyst","label":"肝囊肿","expands":true},
      {"id":"lesion","label":"肝脏占位性病变","expands":true},
      {"id":"abnormal","label":"其他异常","expands":true}
    ]'::jsonb),
    ('CT-腹部', 'f8', '[
      {"id":"normal","label":"脾脏未见明显异常"},
      {"id":"splenomegaly","label":"脾大","expands":true},
      {"id":"lesion","label":"脾脏病变","expands":true},
      {"id":"abnormal","label":"其他异常","expands":true}
    ]'::jsonb),
    ('CT-腹部', 'f9', '[
      {"id":"normal","label":"胰腺未见明显异常"},
      {"id":"atrophy","label":"胰腺萎缩","expands":true},
      {"id":"inflammation","label":"胰腺炎性改变","expands":true},
      {"id":"mass","label":"胰腺占位","expands":true},
      {"id":"abnormal","label":"其他异常","expands":true}
    ]'::jsonb),
    ('CT-腹部', 'f10', '[
      {"id":"normal","label":"肾上腺未见明显异常"},
      {"id":"nodule","label":"肾上腺结节","expands":true},
      {"id":"hyperplasia","label":"肾上腺增生","expands":true},
      {"id":"abnormal","label":"其他异常","expands":true}
    ]'::jsonb),
    ('CT-腹部', 'f11', '[
      {"id":"normal","label":"肾脏及输尿管未见明显异常"},
      {"id":"cyst","label":"肾囊肿","expands":true},
      {"id":"stone","label":"泌尿系结石","expands":true},
      {"id":"hydronephrosis","label":"肾积水","expands":true},
      {"id":"mass","label":"肾脏占位","expands":true},
      {"id":"abnormal","label":"其他异常","expands":true}
    ]'::jsonb),
    ('CT-腹部', 'f12', '[
      {"id":"normal","label":"胃肠道未见明显异常"},
      {"id":"obstruction","label":"肠梗阻表现","expands":true},
      {"id":"inflammation","label":"炎性改变","expands":true},
      {"id":"wall_thickening","label":"管壁增厚","expands":true},
      {"id":"abnormal","label":"其他异常","expands":true}
    ]'::jsonb),
    ('CT-腹部', 'f14', '[
      {"id":"normal","label":"肠系膜及腹膜未见明显异常"},
      {"id":"ascites","label":"腹腔积液","expands":true},
      {"id":"free_air","label":"腹腔游离气体","expands":true},
      {"id":"stranding","label":"脂肪间隙浑浊","expands":true},
      {"id":"abnormal","label":"其他异常","expands":true}
    ]'::jsonb),
    ('CT-腹部', 'f15', '[
      {"id":"normal","label":"未见明显增大淋巴结"},
      {"id":"enlarged","label":"淋巴结增大","expands":true},
      {"id":"limited","label":"显示受限","expands":true},
      {"id":"abnormal","label":"其他异常","expands":true}
    ]'::jsonb),
    ('CT-腹部', 'f16', '[
      {"id":"normal","label":"盆腔脏器未见明显异常"},
      {"id":"postoperative","label":"术后改变","expands":true},
      {"id":"limited","label":"显示受限","expands":true},
      {"id":"abnormal","label":"存在异常","expands":true}
    ]'::jsonb),
    ('CT-腹部', 'f17', '[
      {"id":"normal","label":"骨性结构未见明显异常"},
      {"id":"degenerative","label":"退行性改变","expands":true},
      {"id":"fracture","label":"骨折","expands":true},
      {"id":"lesion","label":"骨性病变","expands":true},
      {"id":"abnormal","label":"其他异常","expands":true}
    ]'::jsonb),

    ('MR-头颅', 'f5', '[
      {"id":"normal","label":"脑室及脑外间隙未见明显异常"},
      {"id":"atrophy","label":"脑萎缩改变","expands":true},
      {"id":"hydrocephalus","label":"脑积水","expands":true},
      {"id":"collection","label":"脑外积液或积血","expands":true},
      {"id":"abnormal","label":"其他异常","expands":true}
    ]'::jsonb),
    ('MR-头颅', 'f7', '[
      {"id":"normal","label":"颅外结构未见明显异常"},
      {"id":"sinus","label":"鼻窦病变","expands":true},
      {"id":"mastoid","label":"乳突积液","expands":true},
      {"id":"orbit","label":"眼眶异常","expands":true},
      {"id":"abnormal","label":"其他异常","expands":true}
    ]'::jsonb),

    ('DR-胸部', 'f6', '[
      {"id":"normal","label":"胸膜及膈肌未见明显异常"},
      {"id":"effusion","label":"胸腔积液","expands":true},
      {"id":"pneumothorax","label":"气胸","expands":true},
      {"id":"elevated_diaphragm","label":"膈肌升高","expands":true},
      {"id":"abnormal","label":"其他异常","expands":true}
    ]'::jsonb),
    ('DR-胸部', 'f7', '[
      {"id":"normal","label":"骨性结构未见明显异常"},
      {"id":"degenerative","label":"退行性改变","expands":true},
      {"id":"fracture","label":"骨折","expands":true},
      {"id":"lesion","label":"骨性病变","expands":true},
      {"id":"abnormal","label":"其他异常","expands":true}
    ]'::jsonb),
    ('DR-胸部', 'f8', '[
      {"id":"none","label":"未见管线"},
      {"id":"expected","label":"管线位置基本符合预期","expands":true},
      {"id":"malposition","label":"管线位置异常","expands":true},
      {"id":"abnormal","label":"其他所见","expands":true}
    ]'::jsonb)
),
rebuilt AS (
    SELECT t.id,
           jsonb_set(
             t.structure,
             '{sections}',
             (
               SELECT jsonb_agg(
                 jsonb_set(
                   section.value,
                   '{fields}',
                   (
                     SELECT jsonb_agg(
                       CASE WHEN mapping.options IS NULL THEN field.value
                            ELSE (field.value - 'kind' - 'options') ||
                                 jsonb_build_object('kind', 'choice', 'options', mapping.options)
                       END
                       ORDER BY field.ordinality
                     )
                     FROM jsonb_array_elements(section.value->'fields') WITH ORDINALITY AS field(value, ordinality)
                     LEFT JOIN option_map mapping
                       ON mapping.template_name=t.name AND mapping.field_id=field.value->>'id'
                   ),
                   true
                 )
                 ORDER BY section.ordinality
               )
               FROM jsonb_array_elements(t.structure->'sections') WITH ORDINALITY AS section(value, ordinality)
             ),
             true
           ) AS structure
    FROM report_templates t
    WHERE t.name IN ('CT-头颅', 'CT-胸部', 'CT-腹部', 'MR-头颅', 'DR-胸部')
)
UPDATE report_templates t SET
    structure = rebuilt.structure,
    version = 3,
    active_version = 3,
    revision = t.revision + 1,
    source = t.source || '{
      "selection_design":"explicit_no_default",
      "selection_version":1,
      "review_status":"needs_local_radiology_review"
    }'::jsonb
FROM rebuilt
WHERE t.id=rebuilt.id;

INSERT INTO report_template_versions
    (template_fk, version, name, modality, body_part, structure, source)
SELECT id, version, name, modality, body_part, structure, source
FROM report_templates t
WHERE t.version=3
  AND t.name IN ('CT-头颅', 'CT-胸部', 'CT-腹部', 'MR-头颅', 'DR-胸部')
  AND NOT EXISTS (
    SELECT 1 FROM report_template_versions v
    WHERE v.template_fk=t.id AND v.version=t.version
  );
