# 报告模板来源与本地化记录

版本：0.4  
日期：2026-08-22  
状态：已接入工程基线，待本机构放射科审核

## 1. 使用原则

本项目没有把公开模板原文直接作为院内签发标准。当前迁移只提取公开模板的章节、观察项和可选项，再重组为中文结构化字段，并在每个模板的 `source` 中保存来源、源模板 ID、详情 URL、许可证 URL和本地审核状态。

上线前仍需由本机构放射科确认：

- 检查技术与扫描协议是否符合本机型和本科室规范；
- 中文术语、正常描述和异常描述是否符合院内习惯；
- 必填项、阴阳性标记、随访建议和危急值流程是否正确；
- 儿童、孕妇、增强禁忌、术后和急诊场景是否需要独立模板；
- 模板是否满足当地法规、质控和病历保存要求。

## 2. 核验来源

### 2.1 RSNA RadReport

- 项目介绍：<https://www.rsna.org/practice-tools/data-tools-and-standards/radreport-reporting-templates>
- 模板库：<https://radreport.org/>
- API：<https://api3.rsna.org/radreport/v1/templates>
- 许可证：<https://www.radreport.org/license.pdf>

RSNA 页面将 RadReport 定位为结构化报告模板库，模板用于展示诊断报告最佳实践。RadReport API 返回模板元数据和 MRRT/HTML 结构。模板库页面同时提示，自 2022 年 12 月起 RSNA 不再评审或发布新模板。因此，`TLAP_Approved` 或历史发布状态只能作为来源元数据，不能代替本机构临床审核。

## 3. 已接入映射

### 3.1 首批 5 个基础模板

| 本地模板 | RSNA 源模板 | 源 ID | 本地提取范围 | 本地审核重点 |
|---|---|---:|---|---|
| CT-头颅 | CT Brain | 50529 | 技术、临床信息、对比、脑实质/出血、占位效应、中线、脑室/脑池、骨窗、鼻窦/乳突、眼眶、意见与建议 | 急性卒中、外伤和增强检查是否拆分；正常语句是否符合急诊流程 |
| CT-胸部 | CT Chest wo Contrast | 50515 | 技术、肺实质/气道、胸膜、心包、纵隔/肺门、血管、胸壁、上腹部、意见与建议 | 平扫与增强应分模板；结节随访不应由模板自动决定 |
| CT-腹部 | CT Abdomen & Pelvis | 50122 | 增强方式、实质脏器、胃肠道、阑尾、肠系膜/腹膜、淋巴结、盆腔、骨骼、血管、意见与建议 | 性别/术后分支、对比剂、急腹症和肿瘤随访需科室确认 |
| MR-头颅 | MR Brain W/O Contrast | 50648 | 临床信息、脑实质、梗死/出血、脑白质、脑室/脑外间隙、流空、颅外结构、意见与建议 | 序列完整性、增强与非增强、卒中/癫痫/肿瘤场景应拆分 |
| DR-胸部 | Chest Xray - 2 Views | 144 | 肺野、心影、纵隔/主动脉、胸膜/膈肌、骨骼、管线、意见与建议 | 单视图与双视图、床旁片、管线位置和危急征象需独立规则 |

详情接口：

- <https://api3.rsna.org/radreport/v1/templates/50529/details>
- <https://api3.rsna.org/radreport/v1/templates/50515/details>
- <https://api3.rsna.org/radreport/v1/templates/50122/details>
- <https://api3.rsna.org/radreport/v1/templates/50648/details>
- <https://api3.rsna.org/radreport/v1/templates/144/details>

### 3.2 第二批 10 个高频部位模板

迁移 `0040_report_template_body_part_expansion.sql` 将内置模板从 5 个扩展到 15 个。选型以“日常高频、跨病种通用、来源结构与本地模板用途一致”为原则，没有把肿瘤分期、术后专病或儿科模板混入通用部位模板。

| 本地模板 | RSNA 源模板 | 源 ID | 本地提取范围 | 本地审核重点 |
|---|---|---:|---|---|
| CT-颈椎 | CT Cervical Spine WO Contrast | 50584 | 骨性结构/排列、椎间盘、椎管/神经孔、分节段、椎旁软组织 | 外伤与退变是否拆分；CT 对软组织和脊髓评价限制的表述 |
| CT-鼻窦 | CT Sinus | 50614 | 各组鼻窦、引流通道、鼻腔/鼻中隔、骨性结构 | 术前导航、牙源性病变和侵袭性鼻窦炎是否需独立模板 |
| CT-泌尿系结石 | CT Renal Stones | 221 | 双肾、输尿管、梗阻/积水、膀胱、腹部附带所见 | 结石尺寸、位置、数量和梗阻程度必须由医生填写，不自动生成处置建议 |
| MR-颈椎 | MRI Cervical Spine | 50890 | 脊髓、椎体、椎间盘、椎管/神经孔、分节段 | 检查序列、脊髓压迫和异常信号的危急流程 |
| MR-腰椎 | MR Lumbar Spine | 50592 | 椎体/骨髓、脊髓圆锥/马尾、椎间盘、椎管/神经孔、分节段 | 编号变异、术后脊柱、马尾综合征及神经根定位 |
| MR-膝关节 | MR Right Knee | 303 | 半月板、韧带、积液/滑膜、骨软骨、伸膝装置 | 模板已去除固定右侧含义，侧别必须在检查技术字段主动填写 |
| DR-腹部 | Abdomen Xray | 99 | 肠气分布、异常钙化、游离气体、骨性结构、管线 | 单立位/卧位与急腹症系列的可诊断范围；游离气体危急流程 |
| DR-骨盆 | Pelvis | 224 | 骨盆环/髋关节、骨质、骶髂关节/耻骨联合、软组织 | 创伤片质量、隐匿骨折和进一步 CT/MR 建议规则 |
| DR-肩关节 | Shoulder Radiographs | 50023 | 盂肱关节、肩锁关节、骨性结构、邻近软组织/肺部 | 侧别、投照体位和脱位方向必须明确记录 |
| DR-踝关节 | Ankle Xray | 142 | 骨性结构、骨质、关节对位/间隙、软组织 | 侧别、负重位、骨折分型和儿童骨骺场景 |

详情接口：

- <https://api3.rsna.org/radreport/v1/templates/50584/details>
- <https://api3.rsna.org/radreport/v1/templates/50614/details>
- <https://api3.rsna.org/radreport/v1/templates/221/details>
- <https://api3.rsna.org/radreport/v1/templates/50890/details>
- <https://api3.rsna.org/radreport/v1/templates/50592/details>
- <https://api3.rsna.org/radreport/v1/templates/303/details>
- <https://api3.rsna.org/radreport/v1/templates/99/details>
- <https://api3.rsna.org/radreport/v1/templates/224/details>
- <https://api3.rsna.org/radreport/v1/templates/50023/details>
- <https://api3.rsna.org/radreport/v1/templates/142/details>

### 3.3 第三批 10 个高频部位模板

迁移 `0042_report_template_body_part_expansion_2.sql` 将内置模板从 15 个扩展到 25 个，继续补齐脊柱和四肢关节。候选模板逐一通过 RSNA 官方 API 核验；因官方库中未找到通用 MR 肩关节模板，最终使用来源明确的 MR 胸椎替代，没有把甲状旁腺、直肠癌、术后假体、儿童或固定单侧专病模板作为通用模板。

| 本地模板 | RSNA 源模板 | 源 ID | 本地提取范围 | 本地审核重点 |
|---|---|---:|---|---|
| CT-腰椎 | CT Lumbar Spine WO Contrast | 50585 | 椎体编号/排列、骨性结构、椎间盘、椎管/神经孔、分节段、椎旁软组织 | CT 对椎间盘和神经结构评价限制；编号变异、外伤与退变场景是否拆分 |
| CT-膝关节 | CT Knee | 50833 | 骨折部位/特征、胫骨平台累及、对位、积液/脂血平面、伸膝装置及软组织 | 骨折分类、神经血管/筋膜室征象和术前测量是否需独立创伤模板 |
| MR-髋关节 | MR Hip | 55 | 对位/撞击形态、积液/滑膜、盂唇/软骨、肌腱附着点、骨髓及邻近结构 | 侧别、盂唇分区、撞击参数和髋臼发育测量需科室统一 |
| MR-腕关节 | MR Wrist | 73 | 对位/尺骨变异、积液、腕骨间韧带、TFCC、伸屈肌腱、关节退变及骨性结构 | 腕骨不稳、TFCC 分型、肌腱间室和术后场景的标准术语 |
| MR-踝关节 | MR Ankle | 41 | 内外侧肌腱/韧带、下胫腓联合、跟腱/足底筋膜、关节软骨、骨髓及软组织 | 韧带分级、骨软骨损伤分期、肌腱分区和侧别必须主动确认 |
| MR-胸椎 | MR Thoracic Spine | 50594 | 脊髓、椎体/骨髓、椎间盘、椎管/神经孔、分节段及椎旁软组织 | 脊髓压迫和异常信号的危急流程；扫描范围与编号方法 |
| DR-腰椎 | Lumbar Spine Xray | 156 | 椎体数目/排列、椎体、椎间隙及软组织 | 负重位、屈伸位、编号变异、骨质疏松和隐匿骨折场景 |
| DR-膝关节 | Knee Xray - Normal | 152 | 骨性结构、关节对位、间隙/退变、软组织及积液 | 负重位、髌股位、双侧对照和关节置换应使用不同协议或模板 |
| DR-腕关节 | Wrist Xray | 157 | 骨性结构、关节对位/腕骨间隙、退变及软组织 | 投照体位、舟骨隐匿骨折、腕骨不稳和儿童骨骺场景 |
| DR-足部 | Foot Xray - Normal | 148 | 骨性结构、关节对位、间隙/退变及软组织 | 负重位、侧别、Lisfranc 损伤和儿童骨骺场景 |

详情接口：

- <https://api3.rsna.org/radreport/v1/templates/50585/details>
- <https://api3.rsna.org/radreport/v1/templates/50833/details>
- <https://api3.rsna.org/radreport/v1/templates/55/details>
- <https://api3.rsna.org/radreport/v1/templates/73/details>
- <https://api3.rsna.org/radreport/v1/templates/41/details>
- <https://api3.rsna.org/radreport/v1/templates/50594/details>
- <https://api3.rsna.org/radreport/v1/templates/156/details>
- <https://api3.rsna.org/radreport/v1/templates/152/details>
- <https://api3.rsna.org/radreport/v1/templates/157/details>
- <https://api3.rsna.org/radreport/v1/templates/148/details>

核验日期为 2026-08-22。核验内容包括官方 API 返回的模板 ID、标题、当前版本元数据、模板章节和观察项；本地中文选项是基于这些观察项重组的快捷录入结构，不代表 RSNA 原文或院内正式术语。

## 4. 工程落点

- 数据迁移：`crates/pacs-db/migrations/0038_report_template_real_world.sql`、`0039_report_template_quick_choices.sql`、`0040_report_template_body_part_expansion.sql`、`0041_report_template_ankle_view_wording.sql`、`0042_report_template_body_part_expansion_2.sql`
- 模板生命周期：active 模板、独立草稿、不可变版本和归档状态；
- 医生端：模板生成受控字段，不再把字段标签插入自由文本；
- 报告保存：结构化快照和可读文本同时保存，历史报告不再查询模板表；
- 管理员端：显示来源、字段概览、草稿、发布、归档和版本历史；
- 服务端：校验结构版本、章节、字段 ID、必填项、选择项、数值范围和大小上限；
- 审核约束：结构化报告需退回原作者修改字段，避免审核人只改文本造成结构化数据不一致。

## 5. 当前临床边界

当前 25 个模板已经达到“可以进行真实科室试用和术语评审”的工程状态，但尚不能标记为“无需验证即可临床签发”。至少还需要：放射科双人审查、脱敏历史报告回顾测试、危急值流程联调、打印/PDF 版式确认，以及试运行期间的漏项和误导性默认值监测。

## 6. 快捷选择设计

迁移 `0039_report_template_quick_choices.sql` 将常见器官和征象从纯文本改成快捷选择：常见正常描述、典型异常、显示受限和“其他异常”。选择带 `expands` 的异常项后，医生仍可补充部位、大小、数量、程度及与既往比较。

临床信息、检查技术、其他所见和需要综合判断的最终诊断仍保留文本。系统不会预选“正常”、不会提供一键全正常，也不会根据模板选项自动设置阳性或危急值；每个结论必须由医生主动确认。
