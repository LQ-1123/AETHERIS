-- Expand the built-in report catalog with common CT, MR and DR body parts.
--
-- The structures below are a Chinese local re-composition of the sections and
-- observation prompts exposed by the corresponding RSNA RadReport templates.
-- They are not copied template text and remain explicitly pending local
-- radiology review. Choice values are intentionally empty at report creation;
-- the radiologist must make every clinical selection.

WITH seed(name, modality, body_part, source_id, derived_from, structure) AS (
    VALUES
    ('CT-颈椎', 'CT', 'cervical_spine', '50584', 'CT Cervical Spine WO Contrast', $json${
      "schema_version": 1,
      "sections": [
        {"id":"findings","title":"影像所见","fields":[
          {"id":"f1","kind":"text","label":"检查技术","required":true},
          {"id":"f2","kind":"text","label":"临床信息"},
          {"id":"f3","kind":"text","label":"对比检查"},
          {"id":"f4","kind":"choice","label":"骨性结构及排列","options":[
            {"id":"normal","label":"椎体高度及排列基本正常"},
            {"id":"degenerative","label":"退行性改变","expands":true},
            {"id":"fracture","label":"骨折或脱位","expands":true},
            {"id":"lesion","label":"骨性病变","expands":true},
            {"id":"abnormal","label":"其他异常","expands":true}
          ]},
          {"id":"f5","kind":"choice","label":"椎间盘及椎间隙","options":[
            {"id":"normal","label":"椎间隙未见明显异常"},
            {"id":"narrowing","label":"椎间隙变窄","expands":true},
            {"id":"herniation","label":"椎间盘突出或膨出","expands":true},
            {"id":"abnormal","label":"其他异常","expands":true}
          ]},
          {"id":"f6","kind":"choice","label":"椎管及神经孔","options":[
            {"id":"normal","label":"未见明显椎管或神经孔狭窄"},
            {"id":"stenosis","label":"椎管或神经孔狭窄","expands":true},
            {"id":"mass","label":"椎管内占位或异常软组织","expands":true},
            {"id":"abnormal","label":"其他异常","expands":true}
          ]},
          {"id":"f7","kind":"text","label":"分节段所见"},
          {"id":"f8","kind":"choice","label":"椎旁软组织","options":[
            {"id":"normal","label":"椎旁软组织未见明显异常"},
            {"id":"swelling","label":"椎旁软组织肿胀或积液","expands":true},
            {"id":"abnormal","label":"其他异常","expands":true}
          ]},
          {"id":"f9","kind":"text","label":"其他所见"}
        ]},
        {"id":"impression","title":"诊断意见","fields":[{"id":"i1","kind":"text","label":"诊断意见","required":true}]},
        {"id":"recommendation","title":"建议","fields":[{"id":"r1","kind":"text","label":"建议"}]}
      ]
    }$json$::jsonb),
    ('CT-鼻窦', 'CT', 'sinuses', '50614', 'CT Sinus', $json${
      "schema_version": 1,
      "sections": [
        {"id":"findings","title":"影像所见","fields":[
          {"id":"f1","kind":"text","label":"检查技术","required":true},
          {"id":"f2","kind":"text","label":"临床信息"},
          {"id":"f3","kind":"text","label":"对比检查"},
          {"id":"f4","kind":"choice","label":"蝶窦及后组筛窦","options":[
            {"id":"clear","label":"含气良好，未见明显异常"},
            {"id":"opacification","label":"黏膜增厚或窦腔混浊","expands":true},
            {"id":"fluid","label":"液平或积液","expands":true},
            {"id":"abnormal","label":"其他异常","expands":true}
          ]},
          {"id":"f5","kind":"choice","label":"额窦、前组筛窦及上颌窦","options":[
            {"id":"clear","label":"含气良好，未见明显异常"},
            {"id":"opacification","label":"黏膜增厚或窦腔混浊","expands":true},
            {"id":"fluid","label":"液平或积液","expands":true},
            {"id":"abnormal","label":"其他异常","expands":true}
          ]},
          {"id":"f6","kind":"choice","label":"窦口鼻道复合体","options":[
            {"id":"patent","label":"引流通道通畅"},
            {"id":"obstructed","label":"引流通道阻塞或狭窄","expands":true},
            {"id":"abnormal","label":"其他异常","expands":true}
          ]},
          {"id":"f7","kind":"choice","label":"鼻腔及鼻中隔","options":[
            {"id":"normal","label":"鼻腔通畅，鼻中隔无明显偏曲"},
            {"id":"deviation","label":"鼻中隔偏曲或骨棘","expands":true},
            {"id":"polyp","label":"鼻息肉样改变","expands":true},
            {"id":"abnormal","label":"其他异常","expands":true}
          ]},
          {"id":"f8","kind":"choice","label":"骨性结构及其他","options":[
            {"id":"normal","label":"骨性结构未见明显异常"},
            {"id":"postoperative","label":"术后改变","expands":true},
            {"id":"fracture","label":"骨折或骨质破坏","expands":true},
            {"id":"abnormal","label":"其他异常","expands":true}
          ]}
        ]},
        {"id":"impression","title":"诊断意见","fields":[{"id":"i1","kind":"text","label":"诊断意见","required":true}]},
        {"id":"recommendation","title":"建议","fields":[{"id":"r1","kind":"text","label":"建议"}]}
      ]
    }$json$::jsonb),
    ('CT-泌尿系结石', 'CT', 'urinary_tract', '221', 'CT Renal Stones', $json${
      "schema_version": 1,
      "sections": [
        {"id":"findings","title":"影像所见","fields":[
          {"id":"f1","kind":"text","label":"检查技术","required":true},
          {"id":"f2","kind":"text","label":"临床信息"},
          {"id":"f3","kind":"text","label":"对比检查"},
          {"id":"f4","kind":"choice","label":"右肾结石","options":[
            {"id":"none","label":"未见结石"},
            {"id":"single","label":"单发结石","expands":true},
            {"id":"multiple","label":"多发结石","expands":true},
            {"id":"abnormal","label":"其他异常","expands":true}
          ]},
          {"id":"f5","kind":"choice","label":"左肾结石","options":[
            {"id":"none","label":"未见结石"},
            {"id":"single","label":"单发结石","expands":true},
            {"id":"multiple","label":"多发结石","expands":true},
            {"id":"abnormal","label":"其他异常","expands":true}
          ]},
          {"id":"f6","kind":"choice","label":"输尿管及梗阻","options":[
            {"id":"none","label":"未见输尿管结石或梗阻"},
            {"id":"ureteral_stone","label":"输尿管结石","expands":true},
            {"id":"hydronephrosis","label":"肾积水或输尿管扩张","expands":true},
            {"id":"abnormal","label":"其他异常","expands":true}
          ]},
          {"id":"f7","kind":"choice","label":"膀胱","options":[
            {"id":"normal","label":"膀胱未见明显异常"},
            {"id":"stone","label":"膀胱结石","expands":true},
            {"id":"wall_thickening","label":"膀胱壁增厚或不规则","expands":true},
            {"id":"limited","label":"充盈不足，评价受限","expands":true}
          ]},
          {"id":"f8","kind":"choice","label":"肝胆胰脾及肠道","options":[
            {"id":"normal","label":"所示脏器未见明显异常"},
            {"id":"abnormal","label":"存在异常","expands":true},
            {"id":"limited","label":"非增强检查，评价受限","expands":true}
          ]},
          {"id":"f9","kind":"choice","label":"肺底及其他","options":[
            {"id":"normal","label":"肺底及其他所见未见明显异常"},
            {"id":"abnormal","label":"存在其他异常","expands":true}
          ]}
        ]},
        {"id":"impression","title":"诊断意见","fields":[{"id":"i1","kind":"text","label":"诊断意见","required":true}]},
        {"id":"recommendation","title":"建议","fields":[{"id":"r1","kind":"text","label":"建议"}]}
      ]
    }$json$::jsonb),
    ('MR-颈椎', 'MR', 'cervical_spine', '50890', 'MRI Cervical Spine', $json${
      "schema_version": 1,
      "sections": [
        {"id":"findings","title":"影像所见","fields":[
          {"id":"f1","kind":"text","label":"检查序列及技术","required":true},
          {"id":"f2","kind":"text","label":"临床信息"},
          {"id":"f3","kind":"text","label":"对比检查"},
          {"id":"f4","kind":"choice","label":"脊髓","options":[
            {"id":"normal","label":"脊髓形态及信号未见明显异常"},
            {"id":"signal","label":"脊髓异常信号","expands":true},
            {"id":"compression","label":"脊髓受压或变细","expands":true},
            {"id":"limited","label":"显示受限","expands":true}
          ]},
          {"id":"f5","kind":"choice","label":"椎体及排列","options":[
            {"id":"normal","label":"椎体高度及排列基本正常"},
            {"id":"degenerative","label":"退行性改变","expands":true},
            {"id":"fracture","label":"骨折或异常信号","expands":true},
            {"id":"abnormal","label":"其他异常","expands":true}
          ]},
          {"id":"f6","kind":"choice","label":"椎间盘","options":[
            {"id":"normal","label":"椎间盘未见明显异常"},
            {"id":"desiccation","label":"椎间盘变性","expands":true},
            {"id":"bulge","label":"椎间盘膨出或突出","expands":true},
            {"id":"abnormal","label":"其他异常","expands":true}
          ]},
          {"id":"f7","kind":"choice","label":"椎管及神经孔","options":[
            {"id":"normal","label":"未见明显狭窄"},
            {"id":"stenosis","label":"椎管或神经孔狭窄","expands":true},
            {"id":"mass","label":"占位或异常软组织","expands":true}
          ]},
          {"id":"f8","kind":"text","label":"C2-T1 分节段所见"},
          {"id":"f9","kind":"text","label":"其他所见"}
        ]},
        {"id":"impression","title":"诊断意见","fields":[{"id":"i1","kind":"text","label":"诊断意见","required":true}]},
        {"id":"recommendation","title":"建议","fields":[{"id":"r1","kind":"text","label":"建议"}]}
      ]
    }$json$::jsonb),
    ('MR-腰椎', 'MR', 'lumbar_spine', '50592', 'MR Lumbar Spine', $json${
      "schema_version": 1,
      "sections": [
        {"id":"findings","title":"影像所见","fields":[
          {"id":"f1","kind":"text","label":"检查序列及技术","required":true},
          {"id":"f2","kind":"text","label":"临床信息"},
          {"id":"f3","kind":"text","label":"对比检查"},
          {"id":"f4","kind":"choice","label":"椎体及骨髓信号","options":[
            {"id":"normal","label":"椎体高度及骨髓信号未见明显异常"},
            {"id":"degenerative","label":"退行性骨髓改变","expands":true},
            {"id":"fracture","label":"压缩骨折或骨髓水肿","expands":true},
            {"id":"lesion","label":"局灶性骨性病变","expands":true}
          ]},
          {"id":"f5","kind":"choice","label":"脊髓圆锥及马尾","options":[
            {"id":"normal","label":"脊髓圆锥位置及马尾形态未见明显异常"},
            {"id":"abnormal","label":"存在异常","expands":true},
            {"id":"limited","label":"显示受限","expands":true}
          ]},
          {"id":"f6","kind":"choice","label":"椎间盘","options":[
            {"id":"normal","label":"椎间盘未见明显异常"},
            {"id":"desiccation","label":"椎间盘变性","expands":true},
            {"id":"bulge","label":"椎间盘膨出或突出","expands":true},
            {"id":"abnormal","label":"其他异常","expands":true}
          ]},
          {"id":"f7","kind":"choice","label":"椎管及神经孔","options":[
            {"id":"normal","label":"未见明显狭窄"},
            {"id":"stenosis","label":"椎管或神经孔狭窄","expands":true},
            {"id":"compression","label":"神经根受压","expands":true},
            {"id":"abnormal","label":"其他异常","expands":true}
          ]},
          {"id":"f8","kind":"text","label":"T12-S1 分节段所见"},
          {"id":"f9","kind":"text","label":"其他所见"}
        ]},
        {"id":"impression","title":"诊断意见","fields":[{"id":"i1","kind":"text","label":"诊断意见","required":true}]},
        {"id":"recommendation","title":"建议","fields":[{"id":"r1","kind":"text","label":"建议"}]}
      ]
    }$json$::jsonb),
    ('MR-膝关节', 'MR', 'knee', '303', 'MR Right Knee', $json${
      "schema_version": 1,
      "sections": [
        {"id":"findings","title":"影像所见","fields":[
          {"id":"f1","kind":"text","label":"检查序列及侧别","required":true},
          {"id":"f2","kind":"text","label":"临床信息"},
          {"id":"f3","kind":"text","label":"对比检查"},
          {"id":"f4","kind":"choice","label":"内外侧半月板","options":[
            {"id":"normal","label":"未见明确撕裂"},
            {"id":"medial","label":"内侧半月板异常","expands":true},
            {"id":"lateral","label":"外侧半月板异常","expands":true},
            {"id":"both","label":"双侧半月板异常","expands":true}
          ]},
          {"id":"f5","kind":"choice","label":"交叉及侧副韧带","options":[
            {"id":"intact","label":"韧带连续性及信号基本正常"},
            {"id":"acl","label":"前交叉韧带异常","expands":true},
            {"id":"pcl","label":"后交叉韧带异常","expands":true},
            {"id":"collateral","label":"侧副韧带异常","expands":true}
          ]},
          {"id":"f6","kind":"choice","label":"关节积液及滑膜","options":[
            {"id":"none","label":"未见明显积液或滑膜异常"},
            {"id":"effusion","label":"关节积液","expands":true},
            {"id":"synovitis","label":"滑膜增厚或炎症改变","expands":true},
            {"id":"cyst","label":"囊肿或滑囊积液","expands":true}
          ]},
          {"id":"f7","kind":"choice","label":"骨性结构及软骨","options":[
            {"id":"normal","label":"骨髓信号及关节软骨未见明显异常"},
            {"id":"edema","label":"骨髓水肿或骨挫伤","expands":true},
            {"id":"fracture","label":"骨折","expands":true},
            {"id":"cartilage","label":"软骨损伤或退变","expands":true},
            {"id":"lesion","label":"其他骨性病变","expands":true}
          ]},
          {"id":"f8","kind":"choice","label":"伸膝装置","options":[
            {"id":"normal","label":"伸膝装置连续"},
            {"id":"abnormal","label":"存在异常","expands":true}
          ]},
          {"id":"f9","kind":"text","label":"其他所见"}
        ]},
        {"id":"impression","title":"诊断意见","fields":[{"id":"i1","kind":"text","label":"诊断意见","required":true}]},
        {"id":"recommendation","title":"建议","fields":[{"id":"r1","kind":"text","label":"建议"}]}
      ]
    }$json$::jsonb),
    ('DR-腹部', 'DR', 'abdomen', '99', 'Abdomen Xray', $json${
      "schema_version": 1,
      "sections": [
        {"id":"findings","title":"影像所见","fields":[
          {"id":"f1","kind":"text","label":"检查体位及技术","required":true},
          {"id":"f2","kind":"text","label":"临床信息"},
          {"id":"f3","kind":"text","label":"对比检查"},
          {"id":"f4","kind":"choice","label":"肠气分布","options":[
            {"id":"normal","label":"肠气分布未见明显异常"},
            {"id":"obstruction","label":"肠梗阻可能","expands":true},
            {"id":"ileus","label":"肠麻痹或肠管普遍扩张","expands":true},
            {"id":"limited","label":"肠气较少，评价受限","expands":true}
          ]},
          {"id":"f5","kind":"choice","label":"异常钙化或结石","options":[
            {"id":"none","label":"未见异常钙化"},
            {"id":"calcification","label":"异常钙化","expands":true},
            {"id":"stone","label":"泌尿系或胆道结石影","expands":true}
          ]},
          {"id":"f6","kind":"choice","label":"腹腔游离气体","options":[
            {"id":"none","label":"未见腹腔游离气体"},
            {"id":"present","label":"可疑或明确游离气体","expands":true},
            {"id":"limited","label":"体位或技术限制，评价受限","expands":true}
          ]},
          {"id":"f7","kind":"choice","label":"骨性结构","options":[
            {"id":"normal","label":"骨性结构未见明显异常"},
            {"id":"degenerative","label":"退行性改变","expands":true},
            {"id":"fracture","label":"骨折","expands":true},
            {"id":"abnormal","label":"其他异常","expands":true}
          ]},
          {"id":"f8","kind":"text","label":"管线、软组织及其他所见"}
        ]},
        {"id":"impression","title":"诊断意见","fields":[{"id":"i1","kind":"text","label":"诊断意见","required":true}]},
        {"id":"recommendation","title":"建议","fields":[{"id":"r1","kind":"text","label":"建议"}]}
      ]
    }$json$::jsonb),
    ('DR-骨盆', 'DR', 'pelvis', '224', 'Pelvis', $json${
      "schema_version": 1,
      "sections": [
        {"id":"findings","title":"影像所见","fields":[
          {"id":"f1","kind":"text","label":"检查体位及技术","required":true},
          {"id":"f2","kind":"text","label":"临床信息"},
          {"id":"f3","kind":"text","label":"对比检查"},
          {"id":"f4","kind":"choice","label":"骨盆环及髋关节排列","options":[
            {"id":"normal","label":"骨盆环完整，双侧髋关节对位正常"},
            {"id":"fracture","label":"骨折","expands":true},
            {"id":"dislocation","label":"脱位或半脱位","expands":true},
            {"id":"abnormal","label":"其他异常","expands":true}
          ]},
          {"id":"f5","kind":"choice","label":"骨质及关节间隙","options":[
            {"id":"normal","label":"骨质及关节间隙未见明显异常"},
            {"id":"degenerative","label":"退行性改变","expands":true},
            {"id":"osteopenia","label":"骨量减少","expands":true},
            {"id":"lesion","label":"局灶性骨性病变","expands":true}
          ]},
          {"id":"f6","kind":"choice","label":"骶髂关节及耻骨联合","options":[
            {"id":"normal","label":"未见明显异常"},
            {"id":"degenerative","label":"退行性或炎性改变","expands":true},
            {"id":"abnormal","label":"其他异常","expands":true}
          ]},
          {"id":"f7","kind":"text","label":"软组织及其他所见"}
        ]},
        {"id":"impression","title":"诊断意见","fields":[{"id":"i1","kind":"text","label":"诊断意见","required":true}]},
        {"id":"recommendation","title":"建议","fields":[{"id":"r1","kind":"text","label":"建议"}]}
      ]
    }$json$::jsonb),
    ('DR-肩关节', 'DR', 'shoulder', '50023', 'Shoulder Radiographs', $json${
      "schema_version": 1,
      "sections": [
        {"id":"findings","title":"影像所见","fields":[
          {"id":"f1","kind":"text","label":"检查体位、侧别及技术","required":true},
          {"id":"f2","kind":"text","label":"临床信息"},
          {"id":"f3","kind":"text","label":"对比检查"},
          {"id":"f4","kind":"choice","label":"盂肱关节对位","options":[
            {"id":"normal","label":"盂肱关节对位正常"},
            {"id":"dislocation","label":"脱位或半脱位","expands":true},
            {"id":"degenerative","label":"退行性改变","expands":true},
            {"id":"abnormal","label":"其他异常","expands":true}
          ]},
          {"id":"f5","kind":"choice","label":"肩锁关节","options":[
            {"id":"normal","label":"肩锁关节未见明显异常"},
            {"id":"degenerative","label":"肩锁关节退行性改变","expands":true},
            {"id":"separation","label":"肩锁关节分离","expands":true},
            {"id":"abnormal","label":"其他异常","expands":true}
          ]},
          {"id":"f6","kind":"choice","label":"骨性结构","options":[
            {"id":"normal","label":"未见骨折或局灶性骨性病变"},
            {"id":"fracture","label":"骨折","expands":true},
            {"id":"lesion","label":"骨性病变","expands":true},
            {"id":"postoperative","label":"术后改变","expands":true}
          ]},
          {"id":"f7","kind":"choice","label":"软组织及邻近肺部","options":[
            {"id":"normal","label":"未见明显异常"},
            {"id":"abnormal","label":"存在异常","expands":true},
            {"id":"limited","label":"显示受限","expands":true}
          ]}
        ]},
        {"id":"impression","title":"诊断意见","fields":[{"id":"i1","kind":"text","label":"诊断意见","required":true}]},
        {"id":"recommendation","title":"建议","fields":[{"id":"r1","kind":"text","label":"建议"}]}
      ]
    }$json$::jsonb),
    ('DR-踝关节', 'DR', 'ankle', '142', 'Ankle Xray', $json${
      "schema_version": 1,
      "sections": [
        {"id":"findings","title":"影像所见","fields":[
          {"id":"f1","kind":"text","label":"检查体位、侧别及层数","required":true},
          {"id":"f2","kind":"text","label":"临床信息"},
          {"id":"f3","kind":"text","label":"对比检查"},
          {"id":"f4","kind":"choice","label":"骨性结构","options":[
            {"id":"normal","label":"未见骨折或脱位"},
            {"id":"fracture","label":"骨折","expands":true},
            {"id":"dislocation","label":"脱位或半脱位","expands":true},
            {"id":"lesion","label":"局灶性骨性病变","expands":true}
          ]},
          {"id":"f5","kind":"choice","label":"骨质","options":[
            {"id":"normal","label":"骨质密度基本正常"},
            {"id":"osteopenia","label":"骨量减少","expands":true},
            {"id":"sclerosis","label":"局部硬化或骨赘","expands":true},
            {"id":"abnormal","label":"其他异常","expands":true}
          ]},
          {"id":"f6","kind":"choice","label":"踝关节及足部关节","options":[
            {"id":"normal","label":"关节间隙及对位未见明显异常"},
            {"id":"degenerative","label":"退行性改变","expands":true},
            {"id":"effusion","label":"关节积液或软组织肿胀","expands":true},
            {"id":"abnormal","label":"其他异常","expands":true}
          ]},
          {"id":"f7","kind":"text","label":"其他所见"}
        ]},
        {"id":"impression","title":"诊断意见","fields":[{"id":"i1","kind":"text","label":"诊断意见","required":true}]},
        {"id":"recommendation","title":"建议","fields":[{"id":"r1","kind":"text","label":"建议"}]}
      ]
    }$json$::jsonb)
), inserted AS (
    INSERT INTO report_templates
        (id, institution_id, name, modality, body_part, version, structure, builtin,
         status, active_version, revision, source)
    SELECT gen_random_uuid(), i.id, s.name, s.modality, s.body_part, 1, s.structure, true,
           'active', 1, 1,
           jsonb_build_object(
             'organization', 'RSNA RadReport',
             'source_id', s.source_id,
             'source_url', 'https://api3.rsna.org/radreport/v1/templates/' || s.source_id || '/details',
             'license_url', 'https://www.radreport.org/license.pdf',
             'derived_from', s.derived_from,
             'selection_design', 'explicit_no_default',
             'selection_version', 1,
             'review_status', 'needs_local_radiology_review'
           )
    FROM institutions i CROSS JOIN seed s
    WHERE NOT EXISTS (
      SELECT 1 FROM report_templates existing
      WHERE existing.institution_id=i.id AND existing.name=s.name
    )
    RETURNING id, version, name, modality, body_part, structure, source
)
INSERT INTO report_template_versions
    (template_fk, version, name, modality, body_part, structure, source)
SELECT id, version, name, modality, body_part, structure, source
FROM inserted;

