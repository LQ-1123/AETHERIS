# Changelog

本项目所有值得记录的变更。

## [v0.5.0] — 2026-08-20

### Phase 1 临床工作流

- 新增 Study 级影像质控状态、不可变事件和机构级系统 actor；所有新入库路径自动创建或重开 QC，重复 SOP 内容保持幂等。
- 新增 `view_abnormal_studies` 权限和独立质控工作台；明确异常 Study 从普通诊断队列退出，异常查看权不等于诊断权。
- 新增报告 `returned` 状态和 `POST /api/v1/reports/{report_id}/review/return`，审核人可带原因退回原作者，作者修改后必须重新送审。
- 补齐 QC revision 并发、来源设备检查、报告退回竞争和报告工作台测试隔离；新增质控窗口桌面视觉验收脚本与 `temp/qc-acceptance/` 证据。

### 工程与边界

- 版本号同步到 0.5.0，迁移保持 SQLx 追加式策略。
- Phase 1 不包含 PDF/outbox/HL7、优先级/TAT、危急结果通知或真实医院/安装包/法规验收；详见 [v0.5.0 发布说明](doc/releases/v0.5.0.md)。

## [v0.4.0] — 2026-08-20

### DICOM Query/Retrieve

- 实现 C-MOVE SCP：Study Root 查询、Move Destination 白名单、逐实例 C-STORE 子操作与完成/失败/警告计数响应。
- 实现 C-GET SCP：同一 association 返回 C-STORE 子操作，并保持原始归档实例与传输语法。
- 实现 C-FIND/C-MOVE SCU，管理员可从外部 PACS 查询检查并主动拉取；回传数据继续走现有 C-STORE 幂等入库与来源归属链路。
- `dicom_devices` 新增外部检索源标记、DIMSE 端口与 TLS 配置；未批准设备不能启用，C-MOVE 目的地只从本机 AE 或已批准设备解析。
- 管理控制台新增“外部 PACS / 拉取”页签，支持检索源配置、患者/模态/日期查询和检查级拉取结果。
- 外部拉取改为持久化后台任务，展示 Pending 子操作进度与结果计数，支持任务列表、详情和合作式 C-CANCEL。
- 新增 DCMTK `movescu`/`getscu` 互操作回归，覆盖双实例 Pending、`0xA801 Move Destination Unknown` 和 C-GET Storage 角色协商。

## [v0.3.0] — 2026-08-19

> 完整功能、升级步骤、安装包校验值和已知限制见 [v0.3.0 发布说明](doc/releases/v0.3.0.md)。

### 高级工作列表（患者队列页）

- 独立全屏队列页替换侧栏工作列表：检查级列表（一行一检查）、服务端排序/筛选/分页、来源医院/报告状态/模态/部位/日期组合检索。
- 登录后默认进入队列页（工作列表首页）。
- 双击检查进入阅片，阅片界面左侧恢复「检查 → 序列」患者上下文树（`patient_key` 关联），保留拖拽入工作区分屏。
- 队列页行内 DICOM 标签编辑入口（管理员/技师）。
- **客户端导入功能移除**：不再提供本地文件上传入口，唯一入库途径为 DICOM 协议（C-STORE/STOW）。

### 报告审核闭环

- 提交送审（submit）/ 开始审核（review_start）/ 签发（approve），`review_required` 机构开关（默认关闭，关闭时保留直签）。
- **审核人直接修正模式**：审核人判断是否需要修改——无需修改直接签发；需要修改则审核人改后签发（信任审核人），作者署名保留 + 「审核人已修改」标记，**作者错误计数 +1**（`reviewer_modified` 审计事件聚合）。
- 报告状态 6 态入队列页：待书写 / 书写中 / 待审核 / 审核中 / 已锁定 / 已签发。
- `review_report` 权限位（角色或 `user_permission_grants` 授予）+ 审核人 ≠ 作者硬校验。
- 报告工作台内嵌审核模式（只读预览 + 修改后签发 + 审核意见）+ 审核时间线展示。
- 管理控制台新增“机构设置”：管理员通过 API/UI 开关本机构审核闭环，设置即时生效、跨登录保留，并写入审计日志；非管理员由服务端拒绝。

### 密码重置审批

- 登录页「忘记密码？」→ 提交新密码申请，管理员审批制（仅存 Argon2id 哈希，管理员不可见密码内容）。
- 管理控制台「密码重置」tab：批准 / 驳回，全流程审计留痕。

### 账号管理

- 管理控制台「账号管理」tab：创建账号（首次登录强制改密）、停用/启用（会话吊销）、授予「可审核报告」权限。

### 申请单（检查申请工作流）

- 全新 `exam_requests` 领域模型（迁移 0031）：先申请后检查，申请单自带患者信息 + 模态/部位/临床指征，状态机 待执行 → 已执行 → 已完成。
- 技师申请单页面：列表（按状态筛选）/ 新建 / 编辑 / 绑定已入库检查。
- 患者检查列表支持直接为已入库检查开具申请单；患者快照和 Study 关联由服务端读取并校验。
- 医生端：报告工作台展示申请临床指征，队列页检查行「有申请单」标记。
- 与报告闭环联动：报告签发/审核完成后申请单自动置「已完成」。

### 管理员工作量报表

- 管理控制台「工作量」tab：按用户 × 时间范围（日/周/月/自定义）统计医生报告数（按状态）/ 被审核修改次数（错误数）/ 签发数、技师申请数。

### 工程与文档

- 计划书与验收清单归档至 `temp/completed-specs/`（报告审核闭环、手工验收清单）。
- 版本号 0.2.0 → 0.3.0。
- macOS Apple Silicon DMG 在本机生成；Windows 10/11 x64 安装器由 GitHub Actions 在线构建，安装包版本统一读取 `tauri.conf.json`。
- Rust 格式、Clippy、workspace 测试、PostgreSQL/DCMTK 互操作、Tauri 检查、前端构建与 78 项前端测试通过；最终提交 CI 全绿。
- macOS 内置服务日志不再输出明文随机密码。

## [v0.2.0] — 2026-08-17（增量更新）

> v0.2.0 的打包产物已更新，包含 2026-08-15 之后的全部变更（报告闭环、分栏、状态徽标等）。

### 报告工作台（B2 报告闭环）

- 报告按检查一份（study 级）：去掉领取/释放流程，工作项幂等创建，报告创建/草稿/签发/修订全链路。
- 报告状态徽标接入病人/检查列表：待书写 / 书写中 / 已锁定 / 已签发 四态。
- 结构化报告（template_payload）：所见 / 印象 / 建议 + `is_positive` 阳性标记，签发写入不可变版本快照。
- I2 规则：结构化报告草稿更新必须携带 template_payload，唯一例外是 `clear_template_payload` 迁移开关。
- 报告独立小窗（双屏工作流）：影像与报告分离，`?mode=report` 独立窗口。
- 全屏报告工作台 + 富文本编辑器（所见 / 意见分块）+ 模态模板树（HEAD / CHEST / ABDOMEN）。
- 修订流程（amend）：签发后可发起修订，版本 +1，审计日志记录签发/修订。
- 角色权限：仅 radiologist（医师）可写报告，admin 运行时硬校验拒绝（只读）。

### 界面与交互

- 左侧病人列表与右侧检查信息面板可拖拽调宽（280–520px / 240–420px），宽度持久化到 localStorage。
- 报告状态徽标防遮挡：从绝对定位改为 grid 文档流，长文案自动换行，不再覆盖标题/元数据。
- 管理控制台 tab 修复：文字标签不再竖排堆叠（覆盖 `.segmented` 32px 图标宽度限制）。

### 构建与工程

- 修复 CI 门禁：`cargo fmt` 全量规范化、clippy `-D warnings` 清理（测试补全 `create_report` / `update_report_draft` 新参数、测试库锁改 tokio async）。
- 修复 `detailsWidth` 使用 `Array.prototype.at`（ES2022）超出 tsconfig ES2020 lib 导致的 Windows 构建失败。
- macOS DMG 打包绕过 Tauri bundle_dmg.sh 参数缺陷（`--icon` 约定不匹配），改用 hdiutil 手动创建。
- 双平台产物：`AETHERIS_0.2.0_aarch64.dmg`（macOS Apple Silicon）+ `AETHERIS-Setup-0.2.0-x64.exe`（Windows x64 零依赖安装包，内嵌 PostgreSQL + launcher）。

## [v0.2.0] — 2026-08-15

### GPU Oblique MPR（任意角度多平面重建）

- 进入 MPR 后自动加载 GPU Volume，三视图升级为患者空间联动的斜切面重建。
- 十字交叉线即基准线，拖拽旋转；三平面保持正交且经过同一患者空间中心。
- 双击恢复标准轴向/冠状/矢状；视图显示交面指示、动态方向标签与偏转角度。
- Physical-space accuracy pass：统一 Patient/Voxel/MPR 空间仿射，DICOM IOP/IPP/PixelSpacing 计算几何，支持各向异性体素与真实物理测量。

### 修复

- 进入 MPR 初始帧黑屏、Oblique 旋转方向与鼠标不一致、GLSL `sample` 保留字导致的 GPU 渲染纯黑。

## [v0.1.0] — 2026-08-14

- 首个可用版本：DICOM 网络（DIMSE C-STORE/C-FIND/SCU/SCP）、DICOMweb、持久存储、2D/多窗格阅片、MPR、体渲染、AI 分割、标注、TAG 修订、生命周期、DICOM 路由引擎、管理员控制台（设备/来源归属/用户授权）。
