# Changelog

本项目所有值得记录的变更。

## [v1.1.0] — 2026-08-30

首个发布版安装包（完整 AETHERIS Service 安装包 + 独立 Remote Viewer 安装包），内容为 v1.0.0 基线加上 v1.1-P0 安全与可观测性批次（见下节）。

- 修复 CI：`PACS_JWT_SECRET` 缺失导致 `institution_review_setting_is_persistent_and_admin_only` 测试 500 失败（本地 `.env` 有而 CI 无，现于 workflow env 显式提供）。

## [v1.1-P0 安全与可观测性批次] — 2026-08-30

依据 `v1.1-plan.md`（三维审计：安全与密钥 / 工程质量债 / 临床标准符合性）完成的第一批修复。

### 安全（严重级 S-1 关闭）

- DIMSE 入站访问控制：C-STORE / C-FIND 与 C-MOVE/C-GET 使用同一实时设备白名单（AE+IP 匹配已启用设备，撤销即时生效）；未批准来源收到 0x0122 拒绝且零落盘。新增回归测试 `unapproved_peer_cannot_store`。**行为变更：新设备首次推送/查询会被拒，需管理员审批为启用设备。**
- CORS 移除 `very_permissive()` 回退：未配置 `PACS_WEB_ORIGINS` 时仅放行回环来源（localhost/127.0.0.1/[::1]），生产漏配不再全开放，本地开发不受影响。
- LLM 报告起草加固：provider base_url 强制 HTTPS（本机回环网关例外）；出网前对自由文本做高置信 PHI 检测（18 位居民身份证含校验位、手机号、邮箱），命中拒发并落 `llm_phi_suspected` 审计码。

### 可观测性

- 新增 `/metrics`（Prometheus 文本）：5 个后台 worker 心跳、按类型/状态的作业队列深度、最老排队年龄。
- `/readyz` 从仅查数据库/存储升级为同时检查 worker 心跳（空闲 120s / 忙碌 900s 阈值），worker 卡死不再误报就绪。

### 浏览器部署路径修复（首次以真实后端流量验证 Web Viewer）

- 浏览器路径窗宽窗位预设恒为空导致无法打开远程序列：改为从 DICOM Window Center/Width 标签推导并带位深兜底。
- 服务端新增序列级 WADO metadata（`GET .../series/{uid}/metadata`，PS3.18 §10.4），浏览器一次取全序列几何与显示参数。
- DICOM PN 患者名（`{Alphabetic:...}` 对象）被显示为 `[object Object]`：新增 `dicomPersonName` 正确提取。

### 工程与文档

- 修复 5 个 Playwright 验收脚本与当前 UI 的漂移（CA 输入框禁用态、server-url 缺失、管理台独立窗口截图）；密码重置脚本补充管理台 13 栏目逐栏截图。
- 新增 `v1.1-plan.md`（项目现状总结 + 缺陷清单 + v1.1/v1.2/v1.3 路线图）与 `course-design/`（软件工程课程设计报告及其配图）。
- 回归基线：全 workspace 388 个测试通过（含 8 套 DCMTK 互操作）、clippy `-D warnings` 零告警、`fmt --check` 干净。

## [v1.0.0] — 2026-08-28

### 稳定版门禁与运维

- 定义受控单机构 v1.0 稳定版边界：以合成数据和 DCMTK 模拟器作为实验室互操作证据，不宣称真实医院、法规或临床验收，也不替代核心 PACS。
- CI 增加 Node.js 20、Viewer `npm ci`、Vitest 和生产构建；报告、质控视觉脚本对任何 `pageerror` 严格失败，并提供浏览器 Tauri IPC/event 验收 mock。
- Compose 移除数据库密码、管理员密码和 JWT 密钥默认值，宿主机端口默认只绑定 `127.0.0.1`；服务端支持显式 TLS 证书/私钥/CA 路径并检查私钥权限。
- 新增 `/healthz`、`/readyz`，Compose readiness 使用 `/readyz`；登录具备失败限流，登录/刷新/登出审计保留客户端来源信息。
- 新增 `tools/dcmtk-v1-acceptance.sh`、`tools/backup-v1.sh` 以及备份恢复/回退手册；迁移测试覆盖 `0037 -> 0045` 临床数据、报告模板、AI 运行、机构 AI 设置和 Viewer 快捷键偏好保留。
- 主 Viewer 新增 Windows/Linux 与 macOS 分平台快捷键设置、冲突检测、状态开关和当前窗格/框选/显示区域 PNG 截图。

### 已知边界

- macOS/Windows 安装包、签名、公证、实机升级和哈希仍需在对应平台流水线完成后才能作为分发制品宣称。
- 真实厂商设备、真实医院网络、机构质量签字、正式 PDF/回传、危急值闭环和法规认证不属于本地 v1.0 门禁。

## [v0.6.0] — 2026-08-21

### 报告模板管理

- 内置报告模板目录扩充至 25 个常用 CT/MR/DR 部位模板（迁移 0038-0042），覆盖头颅、脊柱、四肢关节、胸腹盆等真实世界报告基线。
- 模板按「模态 × 部位」组织，字段按解剖结构强制逐项分析（结构化录入防漏诊），常见征象以选项 + 展开描述承载。
- 管理台「报告模板」栏目支持查看模板库、机构启用/停用；报告窗口模板套用与字段展开保持一致（详见 [报告模板与 AI 起草设计](doc/design/report-template-ai-design.md)）。

### AI 起草辅助（医生驱动，不自动签发）

- 新增迁移 `0043_report_ai_runs.sql`（医生主动触发的 LLM 起草记录）与 `0044_institution_llm_settings.sql`（机构级 LLM provider 配置）。
- 新增 `crates/pacs-web/src/llm.rs`：OpenAI 兼容 provider、机构级 API 密钥加密封存（seal/open_api_key）、输入/输出哈希与审计、去标识化调用。
- 报告窗口新增「AI 起草」：医生完成结构化录入后由 LLM 按模板结构生成草稿，标注 AI 参与与模型版本，医生审阅修改后方可保存/提交；AI 产物不自动签发、不影响阳性/危急值判定。

### 界面与工作台

- 报告窗口「编辑 / 预览」分离：左侧结构化逐项录入，右侧所见即所得预览（原型见 `doc/design/report-window-redesign` 验收产物）。
- 角色工具栏重构与实现规格（`doc/design/role-toolbar-*`），按角色收敛高频操作。
- 修复报告渲染、窗口预设、生命周期等若干 Viewer 细节。

### 版本与边界

- 版本号同步到 0.6.0；迁移保持 SQLx 追加式策略（0038-0044）。
- v0.6.0 仍不包含 PDF/outbox/HL7、优先级/TAT、危急结果通知或真实医院/安装包/法规验收；AI 起草为医生驱动的去标识化辅助，非自动诊断。

## [v0.5.0] — 2026-08-20

### Phase 1 临床工作流

- 新增 Study 级影像质控状态、不可变事件和机构级系统 actor；所有新入库路径自动创建或重开 QC，重复 SOP 内容保持幂等。
- 新增 `view_abnormal_studies` 权限和独立质控工作台；明确异常 Study 从普通诊断队列退出，异常查看权不等于诊断权。
- 新增报告 `returned` 状态和 `POST /api/v1/reports/{report_id}/review/return`，审核人可带原因退回原作者，作者修改后必须重新送审。
- 补齐 QC revision 并发、来源设备检查、报告退回竞争和报告工作台测试隔离；新增质控窗口桌面视觉验收脚本与 `temp/qc-acceptance/` 证据。

### 独立管理员工作台

- 管理员专属功能从 Viewer 零散入口收敛到独立窗口：左侧固定功能区，右侧详情区；包含运行概览、设备、外部 PACS、观测对端、Router 目的地与监控、转换任务、生命周期、账号权限、密码重置、工作量和机构设置。AI 插件仍留在 Viewer。
- 来源归属改为异常复核：正常 DIMSE 入站按 Calling AE Title + 来源 IP 自动归属；仅历史未归属或来源冲突时从概览进入，不再作为常驻导航栏目。
- 新增迁移 `0036_route_device_links.sql` 和 `0037_route_device_delete_policy.sql`：Router 目的地可选关联本机构已启用设备，复用 AE/IP 身份；关联存在时必须先解除关联才能物理删除设备。
- 观测对端支持由管理员采纳为待批准设备；Router 配置变更和设备采纳写入审计，服务账号不能执行采纳。
- 修复 Router 监控后切换栏目卡住：Tauri 网络 I/O 不再持有会话锁，Token 刷新单独串行；Router 健康检查限制为 5 秒，前端以请求代际丢弃过期响应并允许导航立即切换。
- 新增空库与 `0035 -> 0037` 迁移测试，以及独立管理员工作台 Playwright 全栏目、Router 挂起导航、1440px/980px 无横向溢出验收。

### 工程与边界

- 版本号同步到 0.5.0，迁移保持 SQLx 追加式策略。
- v0.5.0 不包含 PDF/outbox/HL7、优先级/TAT、危急结果通知或真实医院/安装包/法规验收；详见 [v0.5.0 发布说明](doc/releases/v0.5.0.md)。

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
