-- Expand the built-in report catalog to 25 common CT, MR and DR templates.
--
-- The structures below are a Chinese local re-composition of the sections and
-- observation prompts exposed by the corresponding RSNA RadReport templates.
-- They are not copied template text and remain explicitly pending local
-- radiology review. Choice values are intentionally empty at report creation;
-- the radiologist must make every clinical selection.

WITH seed(name, modality, body_part, source_id, derived_from, structure) AS (
    VALUES
    ('CT-腰椎', 'CT', 'lumbar_spine', '50585', 'CT Lumbar Spine WO Contrast', $json${
      "schema_version": 1,
      "sections": [
        {"id":"findings","title":"影像所见","fields":[
          {"id":"f1","kind":"text","label":"检查技术","required":true},
          {"id":"f2","kind":"text","label":"临床信息"},
          {"id":"f3","kind":"text","label":"对比检查"},
          {"id":"f4","kind":"choice","label":"椎体编号及排列","options":[
            {"id":"normal","label":"椎体编号及排列未见明显异常"},
            {"id":"variant","label":"椎体编号变异","expands":true},
            {"id":"malalignment","label":"侧弯、滑脱或其他排列异常","expands":true}
          ]},
          {"id":"f5","kind":"choice","label":"骨性结构","options":[
            {"id":"normal","label":"椎体高度及骨性结构未见明显异常"},
            {"id":"degenerative","label":"退行性改变","expands":true},
            {"id":"fracture","label":"骨折","expands":true},
            {"id":"lesion","label":"局灶性骨性病变","expands":true}
          ]},
          {"id":"f6","kind":"choice","label":"椎间盘及椎间隙","options":[
            {"id":"normal","label":"椎间隙未见明显异常"},
            {"id":"narrowing","label":"椎间隙变窄","expands":true},
            {"id":"bulge","label":"椎间盘膨出或突出征象","expands":true},
            {"id":"abnormal","label":"其他异常","expands":true}
          ]},
          {"id":"f7","kind":"choice","label":"椎管及神经孔","options":[
            {"id":"normal","label":"未见明显椎管或神经孔狭窄"},
            {"id":"stenosis","label":"椎管或神经孔狭窄","expands":true},
            {"id":"mass","label":"椎管内占位或异常软组织","expands":true}
          ]},
          {"id":"f8","kind":"text","label":"T12-S1 分节段所见"},
          {"id":"f9","kind":"choice","label":"椎旁软组织及其他","options":[
            {"id":"normal","label":"椎旁软组织未见明显异常"},
            {"id":"swelling","label":"肿胀、积液或异常软组织","expands":true},
            {"id":"abnormal","label":"其他异常","expands":true}
          ]}
        ]},
        {"id":"impression","title":"诊断意见","fields":[{"id":"i1","kind":"text","label":"诊断意见","required":true}]},
        {"id":"recommendation","title":"建议","fields":[{"id":"r1","kind":"text","label":"建议"}]}
      ]
    }$json$::jsonb),
    ('CT-膝关节', 'CT', 'knee', '50833', 'CT Knee', $json${
      "schema_version": 1,
      "sections": [
        {"id":"findings","title":"影像所见","fields":[
          {"id":"f1","kind":"text","label":"检查技术及侧别","required":true},
          {"id":"f2","kind":"text","label":"临床信息"},
          {"id":"f3","kind":"text","label":"对比检查"},
          {"id":"f4","kind":"choice","label":"骨折","options":[
            {"id":"none","label":"未见明确骨折"},
            {"id":"femoral","label":"股骨髁骨折","expands":true},
            {"id":"tibial","label":"胫骨平台骨折","expands":true},
            {"id":"patellar","label":"髌骨或腓骨近端骨折","expands":true},
            {"id":"other","label":"其他骨折","expands":true}
          ]},
          {"id":"f5","kind":"choice","label":"骨折特征及累及范围","options":[
            {"id":"none","label":"无需要补充的骨折特征"},
            {"id":"depression","label":"关节面塌陷或压缩","expands":true},
            {"id":"displacement","label":"移位或成角","expands":true},
            {"id":"multicolumn","label":"胫骨平台多柱累及","expands":true}
          ]},
          {"id":"f6","kind":"choice","label":"对位及关节间隙","options":[
            {"id":"normal","label":"关节对位及间隙未见明显异常"},
            {"id":"malalignment","label":"脱位、半脱位或其他对位异常","expands":true},
            {"id":"degenerative","label":"关节退行性改变","expands":true}
          ]},
          {"id":"f7","kind":"choice","label":"关节积液","options":[
            {"id":"none","label":"未见明显关节积液"},
            {"id":"effusion","label":"关节积液","expands":true},
            {"id":"lipohemarthrosis","label":"脂血平面或血性关节积液征象","expands":true}
          ]},
          {"id":"f8","kind":"choice","label":"伸膝装置及韧带","options":[
            {"id":"normal","label":"伸膝装置及可见韧带未见明显异常"},
            {"id":"extensor","label":"伸膝装置异常","expands":true},
            {"id":"ligament","label":"韧带损伤征象","expands":true},
            {"id":"limited","label":"CT 评价受限","expands":true}
          ]},
          {"id":"f9","kind":"choice","label":"软组织及其他","options":[
            {"id":"normal","label":"软组织未见明显异常"},
            {"id":"swelling","label":"软组织肿胀、伤口或水疱","expands":true},
            {"id":"neurovascular","label":"疑似神经血管或筋膜室异常","expands":true},
            {"id":"abnormal","label":"其他异常","expands":true}
          ]}
        ]},
        {"id":"impression","title":"诊断意见","fields":[{"id":"i1","kind":"text","label":"诊断意见","required":true}]},
        {"id":"recommendation","title":"建议","fields":[{"id":"r1","kind":"text","label":"建议"}]}
      ]
    }$json$::jsonb),
    ('MR-髋关节', 'MR', 'hip', '55', 'MR Hip', $json${
      "schema_version": 1,
      "sections": [
        {"id":"findings","title":"影像所见","fields":[
          {"id":"f1","kind":"text","label":"检查序列及侧别","required":true},
          {"id":"f2","kind":"text","label":"临床信息"},
          {"id":"f3","kind":"text","label":"对比检查"},
          {"id":"f4","kind":"choice","label":"对位及股髋撞击形态","options":[
            {"id":"normal","label":"关节对位及股骨头颈形态未见明显异常"},
            {"id":"cam","label":"凸轮型撞击形态","expands":true},
            {"id":"pincer","label":"钳夹型撞击形态","expands":true},
            {"id":"dysplasia","label":"髋臼发育不良或覆盖异常","expands":true}
          ]},
          {"id":"f5","kind":"choice","label":"关节积液及滑膜","options":[
            {"id":"none","label":"未见明显关节积液或滑膜异常"},
            {"id":"effusion","label":"关节积液","expands":true},
            {"id":"synovium","label":"滑膜增厚或异常","expands":true}
          ]},
          {"id":"f6","kind":"choice","label":"盂唇及关节软骨","options":[
            {"id":"normal","label":"盂唇及关节软骨未见明确异常"},
            {"id":"labrum","label":"盂唇撕裂或变性","expands":true},
            {"id":"cartilage","label":"关节软骨损伤或退变","expands":true},
            {"id":"limited","label":"显示受限","expands":true}
          ]},
          {"id":"f7","kind":"choice","label":"肌肉、肌腱及附着点","options":[
            {"id":"normal","label":"肌肉、肌腱及附着点未见明显异常"},
            {"id":"flexor","label":"屈肌或伸肌异常","expands":true},
            {"id":"abductor","label":"外展肌或内收肌异常","expands":true},
            {"id":"hamstring","label":"旋转肌或腘绳肌异常","expands":true}
          ]},
          {"id":"f8","kind":"choice","label":"骨性结构及骨髓","options":[
            {"id":"normal","label":"骨性结构及骨髓信号未见明显异常"},
            {"id":"edema","label":"骨髓水肿或骨挫伤","expands":true},
            {"id":"fracture","label":"骨折","expands":true},
            {"id":"lesion","label":"局灶性骨性病变","expands":true}
          ]},
          {"id":"f9","kind":"choice","label":"神经血管、软组织及盆腔所见","options":[
            {"id":"normal","label":"所示结构未见明显异常"},
            {"id":"abnormal","label":"存在异常","expands":true},
            {"id":"limited","label":"显示范围或图像质量受限","expands":true}
          ]}
        ]},
        {"id":"impression","title":"诊断意见","fields":[{"id":"i1","kind":"text","label":"诊断意见","required":true}]},
        {"id":"recommendation","title":"建议","fields":[{"id":"r1","kind":"text","label":"建议"}]}
      ]
    }$json$::jsonb),
    ('MR-腕关节', 'MR', 'wrist', '73', 'MR Wrist', $json${
      "schema_version": 1,
      "sections": [
        {"id":"findings","title":"影像所见","fields":[
          {"id":"f1","kind":"text","label":"检查序列及侧别","required":true},
          {"id":"f2","kind":"text","label":"临床信息"},
          {"id":"f3","kind":"text","label":"对比检查"},
          {"id":"f4","kind":"choice","label":"对位及尺骨变异","options":[
            {"id":"normal","label":"腕骨对位正常，尺骨变异中性"},
            {"id":"positive","label":"尺骨正变异","expands":true},
            {"id":"negative","label":"尺骨负变异","expands":true},
            {"id":"instability","label":"腕骨不稳或其他对位异常","expands":true}
          ]},
          {"id":"f5","kind":"choice","label":"关节积液","options":[
            {"id":"none","label":"未见明显关节积液"},
            {"id":"mild","label":"少量积液","expands":true},
            {"id":"moderate","label":"中到大量积液","expands":true}
          ]},
          {"id":"f6","kind":"choice","label":"腕骨间韧带及三角纤维软骨","options":[
            {"id":"normal","label":"腕骨间韧带及三角纤维软骨未见明确异常"},
            {"id":"scapholunate","label":"舟月韧带异常","expands":true},
            {"id":"lunotriquetral","label":"月三角韧带异常","expands":true},
            {"id":"tfcc","label":"三角纤维软骨复合体异常","expands":true}
          ]},
          {"id":"f7","kind":"choice","label":"伸肌腱及屈肌腱","options":[
            {"id":"normal","label":"伸肌腱及屈肌腱未见明显异常"},
            {"id":"tendinosis","label":"肌腱病或腱鞘炎","expands":true},
            {"id":"tear","label":"肌腱部分或完全撕裂","expands":true},
            {"id":"tunnel","label":"腕管或 Guyon 管异常","expands":true}
          ]},
          {"id":"f8","kind":"choice","label":"关节软骨及退变","options":[
            {"id":"normal","label":"所示关节软骨未见明显异常"},
            {"id":"osteoarthritis","label":"骨关节退行性改变","expands":true},
            {"id":"erosion","label":"侵蚀或其他关节病变","expands":true}
          ]},
          {"id":"f9","kind":"choice","label":"骨性结构及其他","options":[
            {"id":"normal","label":"骨性结构及软组织未见明显异常"},
            {"id":"fracture","label":"骨折或骨髓水肿","expands":true},
            {"id":"lesion","label":"局灶性骨性病变","expands":true},
            {"id":"abnormal","label":"其他异常","expands":true}
          ]}
        ]},
        {"id":"impression","title":"诊断意见","fields":[{"id":"i1","kind":"text","label":"诊断意见","required":true}]},
        {"id":"recommendation","title":"建议","fields":[{"id":"r1","kind":"text","label":"建议"}]}
      ]
    }$json$::jsonb),
    ('MR-踝关节', 'MR', 'ankle', '41', 'MR Ankle', $json${
      "schema_version": 1,
      "sections": [
        {"id":"findings","title":"影像所见","fields":[
          {"id":"f1","kind":"text","label":"检查序列及侧别","required":true},
          {"id":"f2","kind":"text","label":"临床信息"},
          {"id":"f3","kind":"text","label":"对比检查"},
          {"id":"f4","kind":"choice","label":"对位及骨性结构","options":[
            {"id":"normal","label":"关节对位及骨髓信号未见明显异常"},
            {"id":"malalignment","label":"对位异常","expands":true},
            {"id":"fracture","label":"骨折或骨髓水肿","expands":true},
            {"id":"lesion","label":"局灶性骨性病变","expands":true}
          ]},
          {"id":"f5","kind":"choice","label":"内侧肌腱及韧带","options":[
            {"id":"normal","label":"内侧肌腱及韧带未见明显异常"},
            {"id":"tendon","label":"胫骨后肌腱或屈肌腱异常","expands":true},
            {"id":"deltoid","label":"三角韧带复合体异常","expands":true},
            {"id":"spring","label":"弹簧韧带异常","expands":true}
          ]},
          {"id":"f6","kind":"choice","label":"外侧肌腱及韧带","options":[
            {"id":"normal","label":"外侧肌腱及韧带未见明显异常"},
            {"id":"peroneal","label":"腓骨肌腱或支持带异常","expands":true},
            {"id":"syndesmosis","label":"下胫腓联合韧带异常","expands":true},
            {"id":"lateral","label":"距腓或跟腓韧带异常","expands":true}
          ]},
          {"id":"f7","kind":"choice","label":"跟腱、足底筋膜及后方结构","options":[
            {"id":"normal","label":"跟腱、足底筋膜及后方结构未见明显异常"},
            {"id":"achilles","label":"跟腱病变或撕裂","expands":true},
            {"id":"plantar","label":"足底筋膜异常","expands":true},
            {"id":"posterior","label":"后方撞击或拇长屈肌腱异常","expands":true}
          ]},
          {"id":"f8","kind":"choice","label":"关节及软骨","options":[
            {"id":"normal","label":"踝、距下及跗骨关节未见明显异常"},
            {"id":"effusion","label":"关节积液或滑膜异常","expands":true},
            {"id":"cartilage","label":"软骨或骨软骨损伤","expands":true},
            {"id":"degenerative","label":"退行性改变","expands":true}
          ]},
          {"id":"f9","kind":"choice","label":"前方肌腱及其他软组织","options":[
            {"id":"normal","label":"前方肌腱及其他软组织未见明显异常"},
            {"id":"tendon","label":"胫骨前肌腱或伸肌腱异常","expands":true},
            {"id":"tunnel","label":"跗管或跗骨窦异常","expands":true},
            {"id":"abnormal","label":"其他异常","expands":true}
          ]}
        ]},
        {"id":"impression","title":"诊断意见","fields":[{"id":"i1","kind":"text","label":"诊断意见","required":true}]},
        {"id":"recommendation","title":"建议","fields":[{"id":"r1","kind":"text","label":"建议"}]}
      ]
    }$json$::jsonb),
    ('MR-胸椎', 'MR', 'thoracic_spine', '50594', 'MR Thoracic Spine', $json${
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
          {"id":"f5","kind":"choice","label":"椎体、骨髓及排列","options":[
            {"id":"normal","label":"椎体高度、排列及骨髓信号未见明显异常"},
            {"id":"degenerative","label":"退行性改变","expands":true},
            {"id":"fracture","label":"骨折或骨髓水肿","expands":true},
            {"id":"lesion","label":"局灶性骨性病变","expands":true}
          ]},
          {"id":"f6","kind":"choice","label":"椎间盘","options":[
            {"id":"normal","label":"椎间盘未见明显异常"},
            {"id":"desiccation","label":"椎间盘变性","expands":true},
            {"id":"bulge","label":"椎间盘膨出或突出","expands":true},
            {"id":"abnormal","label":"其他异常","expands":true}
          ]},
          {"id":"f7","kind":"choice","label":"椎管及神经孔","options":[
            {"id":"normal","label":"未见明显椎管或神经孔狭窄"},
            {"id":"stenosis","label":"椎管或神经孔狭窄","expands":true},
            {"id":"mass","label":"椎管内占位或异常软组织","expands":true}
          ]},
          {"id":"f8","kind":"text","label":"分节段所见"},
          {"id":"f9","kind":"choice","label":"椎旁软组织及其他","options":[
            {"id":"normal","label":"椎旁软组织未见明显异常"},
            {"id":"abnormal","label":"存在异常","expands":true},
            {"id":"limited","label":"显示范围或图像质量受限","expands":true}
          ]}
        ]},
        {"id":"impression","title":"诊断意见","fields":[{"id":"i1","kind":"text","label":"诊断意见","required":true}]},
        {"id":"recommendation","title":"建议","fields":[{"id":"r1","kind":"text","label":"建议"}]}
      ]
    }$json$::jsonb),
    ('DR-腰椎', 'DR', 'lumbar_spine', '156', 'Lumbar Spine Xray', $json${
      "schema_version": 1,
      "sections": [
        {"id":"findings","title":"影像所见","fields":[
          {"id":"f1","kind":"text","label":"检查体位、侧别及投照数","required":true},
          {"id":"f2","kind":"text","label":"临床信息"},
          {"id":"f3","kind":"text","label":"对比检查"},
          {"id":"f4","kind":"choice","label":"椎体数目及排列","options":[
            {"id":"normal","label":"腰椎数目及排列未见明显异常"},
            {"id":"variant","label":"腰骶移行椎或椎体数目变异","expands":true},
            {"id":"scoliosis","label":"侧弯","expands":true},
            {"id":"listhesis","label":"椎体滑脱或其他排列异常","expands":true}
          ]},
          {"id":"f5","kind":"choice","label":"椎体","options":[
            {"id":"normal","label":"椎体高度及骨质未见明显异常"},
            {"id":"fracture","label":"压缩骨折或其他骨折","expands":true},
            {"id":"degenerative","label":"退行性骨质改变","expands":true},
            {"id":"lesion","label":"局灶性骨性病变","expands":true}
          ]},
          {"id":"f6","kind":"choice","label":"椎间隙","options":[
            {"id":"normal","label":"椎间隙高度未见明显异常"},
            {"id":"narrowing","label":"椎间隙变窄","expands":true},
            {"id":"abnormal","label":"其他异常","expands":true}
          ]},
          {"id":"f7","kind":"choice","label":"软组织及其他","options":[
            {"id":"normal","label":"椎旁软组织未见明显异常"},
            {"id":"calcification","label":"异常钙化或其他异常密度影","expands":true},
            {"id":"abnormal","label":"其他异常","expands":true},
            {"id":"limited","label":"投照或显示范围受限","expands":true}
          ]}
        ]},
        {"id":"impression","title":"诊断意见","fields":[{"id":"i1","kind":"text","label":"诊断意见","required":true}]},
        {"id":"recommendation","title":"建议","fields":[{"id":"r1","kind":"text","label":"建议"}]}
      ]
    }$json$::jsonb),
    ('DR-膝关节', 'DR', 'knee', '152', 'Knee Xray - Normal', $json${
      "schema_version": 1,
      "sections": [
        {"id":"findings","title":"影像所见","fields":[
          {"id":"f1","kind":"text","label":"检查体位、侧别及投照数","required":true},
          {"id":"f2","kind":"text","label":"临床信息"},
          {"id":"f3","kind":"text","label":"对比检查"},
          {"id":"f4","kind":"choice","label":"骨性结构","options":[
            {"id":"normal","label":"未见骨折或局灶性骨性病变"},
            {"id":"fracture","label":"骨折","expands":true},
            {"id":"lesion","label":"局灶性骨性病变","expands":true},
            {"id":"osteopenia","label":"骨量减少","expands":true}
          ]},
          {"id":"f5","kind":"choice","label":"关节对位","options":[
            {"id":"normal","label":"膝关节对位正常"},
            {"id":"dislocation","label":"脱位或半脱位","expands":true},
            {"id":"deformity","label":"内翻、外翻或其他对位异常","expands":true}
          ]},
          {"id":"f6","kind":"choice","label":"关节间隙及退变","options":[
            {"id":"normal","label":"关节间隙未见明显异常"},
            {"id":"narrowing","label":"关节间隙变窄","expands":true},
            {"id":"degenerative","label":"骨赘或其他退行性改变","expands":true},
            {"id":"erosion","label":"骨侵蚀或其他关节病变","expands":true}
          ]},
          {"id":"f7","kind":"choice","label":"软组织及关节积液","options":[
            {"id":"normal","label":"软组织未见明显异常，未见明显关节积液"},
            {"id":"effusion","label":"关节积液","expands":true},
            {"id":"swelling","label":"软组织肿胀","expands":true},
            {"id":"calcification","label":"软组织钙化或其他异常","expands":true}
          ]}
        ]},
        {"id":"impression","title":"诊断意见","fields":[{"id":"i1","kind":"text","label":"诊断意见","required":true}]},
        {"id":"recommendation","title":"建议","fields":[{"id":"r1","kind":"text","label":"建议"}]}
      ]
    }$json$::jsonb),
    ('DR-腕关节', 'DR', 'wrist', '157', 'Wrist Xray', $json${
      "schema_version": 1,
      "sections": [
        {"id":"findings","title":"影像所见","fields":[
          {"id":"f1","kind":"text","label":"检查体位、侧别及投照数","required":true},
          {"id":"f2","kind":"text","label":"临床信息"},
          {"id":"f3","kind":"text","label":"对比检查"},
          {"id":"f4","kind":"choice","label":"骨性结构","options":[
            {"id":"normal","label":"未见骨折或局灶性骨性病变"},
            {"id":"fracture","label":"骨折","expands":true},
            {"id":"lesion","label":"局灶性骨性病变","expands":true},
            {"id":"osteopenia","label":"骨量减少","expands":true}
          ]},
          {"id":"f5","kind":"choice","label":"关节对位及腕骨间隙","options":[
            {"id":"normal","label":"关节对位及腕骨间隙未见明显异常"},
            {"id":"dislocation","label":"脱位或半脱位","expands":true},
            {"id":"widening","label":"腕骨间隙增宽或不稳征象","expands":true},
            {"id":"malalignment","label":"其他对位异常","expands":true}
          ]},
          {"id":"f6","kind":"choice","label":"关节间隙及退变","options":[
            {"id":"normal","label":"关节间隙未见明显异常"},
            {"id":"narrowing","label":"关节间隙变窄","expands":true},
            {"id":"degenerative","label":"退行性改变","expands":true},
            {"id":"erosion","label":"骨侵蚀或其他关节病变","expands":true}
          ]},
          {"id":"f7","kind":"choice","label":"软组织","options":[
            {"id":"normal","label":"软组织未见明显异常"},
            {"id":"swelling","label":"软组织肿胀","expands":true},
            {"id":"foreign_body","label":"异物或异常钙化","expands":true},
            {"id":"abnormal","label":"其他异常","expands":true}
          ]}
        ]},
        {"id":"impression","title":"诊断意见","fields":[{"id":"i1","kind":"text","label":"诊断意见","required":true}]},
        {"id":"recommendation","title":"建议","fields":[{"id":"r1","kind":"text","label":"建议"}]}
      ]
    }$json$::jsonb),
    ('DR-足部', 'DR', 'foot', '148', 'Foot Xray - Normal', $json${
      "schema_version": 1,
      "sections": [
        {"id":"findings","title":"影像所见","fields":[
          {"id":"f1","kind":"text","label":"检查体位、侧别及投照数","required":true},
          {"id":"f2","kind":"text","label":"临床信息"},
          {"id":"f3","kind":"text","label":"对比检查"},
          {"id":"f4","kind":"choice","label":"骨性结构","options":[
            {"id":"normal","label":"未见骨折或局灶性骨性病变"},
            {"id":"fracture","label":"骨折","expands":true},
            {"id":"lesion","label":"局灶性骨性病变","expands":true},
            {"id":"osteopenia","label":"骨量减少","expands":true}
          ]},
          {"id":"f5","kind":"choice","label":"关节对位","options":[
            {"id":"normal","label":"足部关节对位正常"},
            {"id":"dislocation","label":"脱位或半脱位","expands":true},
            {"id":"malalignment","label":"其他对位异常","expands":true}
          ]},
          {"id":"f6","kind":"choice","label":"关节间隙及退变","options":[
            {"id":"normal","label":"关节间隙未见明显异常"},
            {"id":"narrowing","label":"关节间隙变窄","expands":true},
            {"id":"degenerative","label":"退行性改变","expands":true},
            {"id":"erosion","label":"骨侵蚀或其他关节病变","expands":true}
          ]},
          {"id":"f7","kind":"choice","label":"软组织","options":[
            {"id":"normal","label":"软组织未见明显异常"},
            {"id":"swelling","label":"软组织肿胀","expands":true},
            {"id":"foreign_body","label":"异物或异常钙化","expands":true},
            {"id":"abnormal","label":"其他异常","expands":true}
          ]}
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
