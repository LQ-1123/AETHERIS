# AETHERIS 管理员工作台可用性、PACS 业务逻辑与界面排版评审报告

> **评审对象**：AETHERIS 管理员端（工作台 UI、交互逻辑、样式布局与前后端业务闭环）  
> **参考依据**：真实医院信息科 / 放射科 PACS 运维管理工作流、Nielsen 十大可用性原则，以及对 `apps/viewer/src/admin-console.ts`、`lifecycle-panel.ts`、`router-panel.ts`、`transform-tasks-panel.ts`、`main.ts`、`index.html`、`styles.css` 与 `crates/pacs-web`、`crates/pacs-auth` 的源码级审查。

---

## 执行摘要与综合评分

**总体结论**：AETHERIS 管理员工作台拥有**非常扎实的医疗合规与安全底座**（例如：设备先审批后使用、管理员不接触用户密码明文、生命周期“预演→启用→执行”防误删、Legal Hold 熔断宽限期、临床签发与系统管理职责隔离、机构隔离与写操作审计），已经具备中小型医疗机构 PACS 管理系统的核心骨架。

但在对照**真实医院 PACS 运维场景**、**人机交互基本原则**及**前端源码与样式实现**后，可以确认目前存在三类制约实际落地的突出问题：
1. **医院业务闭环存在断层**：部分后端已实现的刚需能力（全院审计日志查询、Router 自动转发规则与失败重放、服务账号管理）未接入前端；节点与对端管理被拆碎成 5 个栏目且存在重复审批。
2. **关键交互 Bug 与性能瓶颈**：存在“外部 PACS 查询后条件被清空且默认源错位”“Web 弹窗缺少关闭按钮”“用户授权 N+1 串行请求瀑布”“账号角色修改不联动权限复选框”等高影响缺陷。
3. **代码级排版错位与视觉割裂**：“账号管理”行内 6 个控件硬塞入 5 列 CSS Grid 导致按钮换行错位；左侧导航「报告模板」图标未注册导致文字左偏不齐；多处文本低至 `9px–10px`；3 套独立设计的样式体系混拼在同一外壳内且存在嵌套滚动条冲突。

### 五维综合评分（满分 5 分）

| 评估维度 | 评分 | 核心评价 |
| --- | :---: | --- |
| **合规与安全边界** | 4.5 / 5 | 零密码接触、临床签发隔离、设备准入与范围授权、Legal Hold 熔断与不可变审计设计成熟 |
| **医院 PACS 业务闭环** | 3.0 / 5 | 核心模块齐备，但审计查询、自动路由规则、投递失败重放、模板新建与磁盘/服务大盘缺失 |
| **工作流顺畅度** | 2.8 / 5 | 对端管理跨 5 页割裂，入职开户与批量设备授权需逐人点选，大型医院规模下效率偏低 |
| **人机交互友好度** | 2.6 / 5 | 存在检索源重置/轮询冲刷 Bug、N+1 请求阻塞、无搜索分页、纯 UID 审批缺患者上下文 |
| **界面排版与视觉一致性** | 2.5 / 5 | 账号行控件 6 塞 5 错位、缺失图标、9–10px 极小字号、3 套风格混用与嵌套滚动冲突 |

### 最值得保留的 5 个亮点设计

1. **严格的权责分离（SoD）**：管理员可管设备、账号、标签与生命周期，但不能代写临床报告，也无法看到密码 Reset 的明文，符合医院医疗文书合规与等保要求。
2. **观测对端采纳机制（Observed Peers）**：从真实入站 DIMSE 连接中捕获 `Calling AE + IP` 一键采纳为 `pending` 设备，既大幅降低医院新装机联调时手工录错 AE Title 的概率，又保留了人工审批关卡。
3. **生命周期防呆四步法 + 宽限期与 Legal Hold 熔断**：策略修改后必须“重新预演”才允许执行，物理清除默认 168 小时宽限期且支持 Legal Hold 自动暂停倒计时，极大降低 PACS 误删影像的灾难性风险。
4. **模板草稿/发布隔离**：模板编辑保存为草稿、经科室审核确认后再发布，且新版本不影响历史报告，符合放射科文书质控习惯。
5. **不锁死全局导航的后台刷新隔离**：工具面板的慢请求或健康检查错误不会锁死管理员左侧栏切换，保障了并发运维可用性。

---

## 一、真实医院 PACS 管理逻辑与工作流评审

### 1.1 节点与对端管理过度割裂，方向语义错位

在真实医院信息科（IT）与 PACS 管理员的心智模型中，外部连接通常只分两类：**入站数据源（拍片设备 / 推送端）** 和 **远程协作节点（外部 PACS / 会诊归档站）**。但当前工作台将其拆分为 **5 个分散入口**：

| 当前栏目 | 实际职责 | 真实医院工作流痛点 |
| --- | --- | --- |
| **观测对端** | 查看入站连接，采纳为 `pending` 设备 | 采纳完无法直接在本页批准，必须跳去「设备管理」 |
| **设备管理** | 注册、批准、启停入站设备 | 看不到该设备是否已配成检索源或关联路由目的地 |
| **外部 PACS** | 配置检索端口/TLS + 日常 C-FIND/C-MOVE | 管理员配置与日常查询拉取混杂，且依赖前一步批准 |
| **Router 目的地** | 新建/编辑/关联设备/批准/检查/删除 | 同样可以“批准”和“删除”目的地 |
| **Router 监控** | 拓扑展示 + 「接入申请」同意/拒绝 | 又一套「批准/拒绝」入口，与 Router 目的地职责重叠 |

**核查出的具体逻辑缺陷**：
- **重复审批入口**：`Router 监控` 中的「接入申请（同意/拒绝）」与 `Router 目的地` 中的「批准/删除」操作的是同一批 `approval_status === 'pending'` 的 `RouteDestination`（见 [router-panel.ts](file:///d:/desktop/aetheris/apps/viewer/src/router-panel.ts#L88-L169) 与 [admin-console.ts](file:///d:/desktop/aetheris/apps/viewer/src/admin-console.ts#L401-L433)）。如果只负责监控的人看到“接入申请”，很容易以为是“外部设备申请入站推送”，实则它是出站路由目的地审批。
- **拓扑方向语义错误**：在 [router-panel.ts](file:///d:/desktop/aetheris/apps/viewer/src/router-panel.ts#L110-L120) 中，出站转发目的地 `RouteDestination` 被硬编码为 `side: 'inbound'` 渲染到拓扑图中，与实际“出站转发（Outbound）”方向相反。

### 1.2 账号与设备授权割裂，缺乏批量治理能力

- **入职建号流程断裂**：医院新入职一批规培生或放射科医师（常为 10–30 人），管理员在「账号管理」创建完账号后，必须切换到「用户授权」，在全部用户列表里重新找到这批人，逐人、逐台设备勾选保存（见 [admin-console.ts](file:///d:/desktop/aetheris/apps/viewer/src/admin-console.ts#L1089-L1141)）。医院真实场景中设备常有几十台，缺少 **「全选 / 反选」「按模态/院区批量授权」「按角色模板继承授权」**。
- **无效授权对象干扰**：「用户授权」列表把所有账号一视同仁列出，包括**天然豁免设备授权的 `admin` 账号**以及**已停用账号**（见 [admin-console.ts](file:///d:/desktop/aetheris/apps/viewer/src/admin-console.ts#L1089-L1100)），容易让管理员误以为还要给管理员或离职账号勾选设备。

### 1.3 后端已有能力未接入前端，医院运维闭环断裂

对照后端源码检查，发现以下关键能力后端已实现或已有雏形，但管理员工作台未提供界面：

1. **全院系统审计日志查询缺失（等保与医疗举证刚需）**：
   - 后端 [audit.rs](file:///d:/desktop/aetheris/crates/pacs-auth/src/audit.rs) 记录了账号变更、设备审批、授权替换、标签修订、报告操作等大量审计事件，`Role::Admin` 也拥有 `view_audit_log` 权限，但工作台仅在「生命周期 → 审批审计」中能看到存储相关事件，缺少全院级 **审计日志检索与导出界面**（医院信息科应对医疗纠纷追溯、三甲评审与等保检查时必查）。
2. **Router 自动转发规则与投递失败重放缺失**：
   - 后端 [router.rs](file:///d:/desktop/aetheris/crates/pacs-web/src/router.rs#L42-L46) 已提供 `/router/rules`（自动转发规则 CRUD）、`/router/deliveries`（投递历史）与 `/router/deliveries/{id}/replay`（失败重放）接口；但当前工作台只有静态的「Router 目的地」配置和主界面手工「分享」，管理员**无法配置“某模态/某设备入库后自动转发给 AI 服务器或院外 PACS”**，更**看不到夜间转发失败的队列并一键重放**。
3. **外部系统服务账号（Service Accounts）管理缺失**：
   - 后端已有 [service_accounts.rs](file:///d:/desktop/aetheris/crates/pacs-auth/src/service_accounts.rs)，但工作台无任何入口创建或授权 HIS/RIS/AI 对接凭证。
4. **报告模板无法“从零新建”且强制编辑 JSON**：
   - [admin-console.ts](file:///d:/desktop/aetheris/apps/viewer/src/admin-console.ts#L1422-L1527) 只能选中已有模板修改、保存草稿、发布或归档，没有「新建模板」按钮；并且结构修改只能展开 `<details>` 手写 JSON，不符合医院放射科主任或信息科管理员的操作能力边界，极易因 JSON 语法错误保存失败。

### 1.4 医院高频运维场景的实用功能缺口

- **设备无法编辑与删除**：设备更换 IP、修改模态提示或注册时写错名称，在「设备管理」中没有「编辑」和「删除」入口；点击「禁用」也没有二次确认，更未提示“禁用将影响哪些关联用户授权、检索源与 Router 目的地”。
- **外部 PACS 低频配置与高频查询混排**：每次查外院片子，顶部都会列出全院所有已启用设备及端口/TLS/启停按钮（见 [admin-console.ts](file:///d:/desktop/aetheris/apps/viewer/src/admin-console.ts#L606-L651)），不仅占用首屏高度，还存在管理员查询时误点「停用检索」的风险。
- **运行概览缺少运维大盘核心信号**：在真实医院机房巡检中，管理员打开首屏最关心的指标——**磁盘总容量/已用百分比告警、本机 DIMSE SCP 监听端口在线状态、今日入库 Study/序列数、C-MOVE 拉取失败数、路由投递失败数、标签转换失败数**——均未在「运行概览」体现。
- **机构设置缺少本机节点与 LLM 连通性测试**：本机 AE Title 与监听端口只能通过 Router 节点只读查看；LLM 配置完成后没有 **「测试连接」** 按钮（见 [admin-console.ts](file:///d:/desktop/aetheris/apps/viewer/src/admin-console.ts#L1579-L1654)），配错 Base URL、模型名或 API Key 后管理员无法当场验证，只能等医生报错。
- **生命周期「自动策略」缺少调度可视化**：页面标题写着“自动策略”，但仅见手动「预演 / 执行」，未显示后台定时轮询频率、上次自动运行时间与运行结果。
- **工作量统计口径不够直观**：缺少按**模态**拆分的检查量、**阳性率 / 危急值统计**、以及**报告 TAT（周转时间）**；表中「已签发状态」与「签发版本」两列无 hover 解释，科室主任容易困惑两者差异。

---

## 二、人机交互（HCI）与功能可用性缺陷评审

对照 Nielsen 十大可用性原则（系统状态可见性、用户控制与自由、防错、识别而非回忆、灵活性与效率、美学与极简设计等），在源码中发现以下可明确复现的交互缺陷：

### 2.1 [P0 严重功能 Bug] 外部 PACS 查询条件重置、源错位与 1.5 秒轮询冲刷

- **源码位置**：[admin-console.ts#L653-L678](file:///d:/desktop/aetheris/apps/viewer/src/admin-console.ts#L653-L678)、[L775-L785](file:///d:/desktop/aetheris/apps/viewer/src/admin-console.ts#L775-L785)
- **缺陷机理**：
  1. 查询表单提交后调用 `await this.renderRetrieval()`，会从头重建 `<select>` 和所有 `<input>`，但类中**没有保存**当前选中的 `source.value`、患者 ID、模态和日期。
  2. 后果一：点击「查询外部检查」后，**所有查询条件瞬间清空**，管理员无法核对刚刚查的是哪个条件，想微调日期重新查必须重填。
  3. 后果二（**数据错发风险**）：`await this.renderRetrievalResults(fragment, source.value)` 是在重新创建 `source` 下拉框之后传入 `source.value` 的！此时下拉框已被重置回第 1 个检索源。如果机构配了 2 个以上外部 PACS，管理员查询第 2 个外部 PACS 后点击结果里的「拉取入库」，**C-MOVE 请求会错误地发往第 1 个检索源**！
  4. 后果三：当下方存在 `queued` / `running` 的拉取任务时，`scheduleRetrievalPolling()` 每 **1.5 秒**调用一次 `this.refresh()` 整页重绘，直接把管理员正在表单里输入的患者 ID 或日期冲掉。

### 2.2 [P0 严重交互缺陷] Web / 模态弹窗模式缺少「关闭」按钮（违反“用户控制与自由”）

- **源码位置**：[index.html#L1163-L1166](file:///d:/desktop/aetheris/apps/viewer/index.html#L1163-L1166)、[admin-console.ts#L117-L148](file:///d:/desktop/aetheris/apps/viewer/src/admin-console.ts#L117-L148)
- **问题说明**：在 Web 浏览器中（无 Tauri 独立窗口时），工作台以 `<dialog>` 模态弹窗打开。然而 `.admin-workbench-heading` 右侧仅放置了 `#admin-console-refresh` 刷新按钮，**没有关闭按钮（`X`）**，也没有点击遮罩层关闭逻辑。不熟悉键盘 `Esc` 键的医院用户打开工作台后将不知道如何返回主阅片队列。

### 2.3 [P0 性能瓶颈] 「用户授权」N+1 串行请求瀑布与缺少加载反馈

- **源码位置**：[admin-console.ts#L177-L184](file:///d:/desktop/aetheris/apps/viewer/src/admin-console.ts#L177-L184)、[L1089-L1113](file:///d:/desktop/aetheris/apps/viewer/src/admin-console.ts#L1089-L1113)、[L1192-L1195](file:///d:/desktop/aetheris/apps/viewer/src/admin-console.ts#L1192-L1195)
- **问题说明**：
  1. **N+1 串行瀑布**：渲染「用户授权」页时，在 `for (const user of this.users)` 循环中同步 `await listUserDeviceGrants(user.id)`。如果医院有 100 个医生技师账号，点一下「用户授权」就会**串行排队发 100 个 HTTP 请求**，界面长时间白屏卡顿且无任何 Loading 提示；「账号管理」则是并发同时发出 N 个 `listUserPermissions` 请求。
  2. **冗余全量预拉取**：每次切换任何非工具栏目（包括「工作量」「报告模板」「机构设置」），`refresh()` 都会无条件请求 `listDevices()`、`listUsers()`、`listPasswordResetRequests()` 三个接口。
  3. **缺少加载态**：切换栏目或点击耗时操作时没有骨架屏或旋转指示器，慢网络下用户容易重复点击。

### 2.4 [P1 逻辑联动 Bug] 「账号管理」切换角色后权限复选框不联动

- **源码位置**：[admin-console.ts#L1216-L1231](file:///d:/desktop/aetheris/apps/viewer/src/admin-console.ts#L1216-L1231)
- **问题说明**：账号行内的 `review`（可审核报告）与 `abnormal`（可查看异常 Study）复选框的 `disabled` 状态仅在初次渲染时根据 `user.role` 计算，**`selectedRole` 下拉框未绑定 `change` 事件**。当管理员把某账号从 `viewer` / `technician` 改为 `radiologist` 时，「可审核报告」复选框依然是灰色的，无法一步到位勾选，必须先「保存」刷新后才能再次勾选并再「保存」一次。

### 2.5 [P1 记忆负担与高危误操作风险] 审批与审计列表只见 UID 不见患者

- **源码位置**：[lifecycle-panel.ts#L227-L246](file:///d:/desktop/aetheris/apps/viewer/src/lifecycle-panel.ts#L227-L246)、[transform-tasks-panel.ts#L54-L82](file:///d:/desktop/aetheris/apps/viewer/src/transform-tasks-panel.ts#L54-L82)
- **问题说明**：
  - 在「生命周期 → 存储」页能看到患者姓名、Patient ID 和模态，但切换到「生命周期 → 审批审计」后，**清除审批**和**不可变审计**列表仅显示一长串 `1.2.840.113619...` 的 `StudyInstanceUID`。批准**物理清除（永久不可恢复删除）**时，管理员无法直接核对患者姓名和检查信息，违背“识别而非回忆”原则。
  - 「转换任务」列表只显示「临床修订/版本回滚」和原因，不显示**目标患者、检查描述以及是哪位技师/管理员发起的**，多人在岗时难以追溯。

### 2.6 [P1 扩展性缺陷] 核心管理列表普遍缺乏搜索、筛选与分页

- 「设备管理」「账号管理」「用户授权」「报告模板」「Router 目的地」均为全量渲染无搜索框；
- 尤其严重的是「生命周期 → 存储」与后端 `/lifecycle/studies`（[lifecycle.rs#L439](file:///d:/desktop/aetheris/crates/pacs-web/src/lifecycle.rs#L439)）均无按患者姓名、Patient ID、模态、存储层级或 Legal Hold 状态的搜索过滤。真实医院库内有数万至数十万个 Study，管理员无法快速定位某位需要紧急设置 Legal Hold 或从冷存储恢复的病人。

### 2.7 [P1 其他防错与用户友好度问题]

- **编辑定位跳脱**：「Router 目的地」列表较长时，点击底部行的「编辑」，编辑器渲染在页面最顶部，页面不会自动滚动到表单处，用户容易以为“点了编辑没反应”。
- **批量归属防错不足**：「来源异常复核」的「归属本页」直接把本页 50 条待归属序列全部归入同一台设备，但列表中可能混合了 CT、MR、DR 等不同模态。没有前置模态筛选时，一旦误确认就会污染大量序列的来源设备记录。
- **工程术语过多且缺少说明**：如 `OpenAI-compatible`、`Base URL`、`STOW-RS`、`Calling/Called AE`、`Legal Hold`、`StudyInstanceUID`、`JSON`，对偏向临床/医技兼任的 PACS 管理员缺少简明中文提示（Tooltip）。
- **无未保存修改提醒**：在「报告模板」JSON 编辑器或「机构设置」LLM 表单修改后若误切其他左侧标签，修改直接丢失。

---

## 三、界面排版与视觉一致性审计（代码级实锤）

通过逐行检查 [styles.css](file:///d:/desktop/aetheris/apps/viewer/src/styles.css)、[index.html](file:///d:/desktop/aetheris/apps/viewer/index.html) 及现有截图，发现以下**明确影响视觉对齐、可读性与交互稳定性的排版问题**：

### 3.1 排版与视觉问题总览表

| 编号 | 严重度 | 所在模块 | 问题现象与根因 | 源码位置 |
| :---: | :---: | --- | --- | --- |
| **L-01** | **高** | **账号管理** | **6 个控件塞入 5 列网格导致「停用/启用」按钮掉到第二行错位**；且 input 通用规则误伤复选框 | `admin-console.ts#L1236`<br>`styles.css#L1754-L1760, L1784` |
| **L-02** | **高** | **左侧导航栏** | **「报告模板」菜单图标 `file-pen-line` 未在 `main.ts` 注册**，导致该项无图标、文字与其他 13 项左边缘不对齐 | `index.html#L1152`<br>`main.ts#L3-L175` |
| **L-03** | **高** | **全局/生命周期/转换任务** | **大面积使用 `9px–10px` 极小字号**（正文主标题 `10px`、按钮与辅助文字 `9px`），在常规显示器上模糊费眼 | `styles.css#L1217, L1264, L4412, L4438, L4463-L4480, L4512, L4523, L4579` |
| **L-04** | **中** | **工作台整体** | **三套视觉规范混拼 + 双重标题栏**：普通页 / 报告模板 / 3 个内嵌工具页的色板、圆角、字号与头部栏风格不统一 | `styles.css#L1292-L1349, L1355-L1358, L1806-L1814` |
| **L-05** | **中** | **工具面板/报告模板** | **多层嵌套滚动条冲突**：外层内容区 `overflow: auto`，内部列表又各自设固定 `max-height` + `overflow: auto`，滚轮易卡死 | `styles.css#L1283, L1307-L1311, L4163, L4444, L4532, L4547` |
| **L-06** | **中** | **设备管理** | 注册表单 2 列放置 5 个元素，提交按钮孤立在第 3 行左侧，且无小屏单列响应式降级 | `styles.css#L1708-L1729` |
| **L-07** | **中** | **Router 目的地** | 列表行右侧一次排入 **7 个控件**（状态+下拉+5 按钮），较窄屏幕下频繁折行显乱；编辑器「取消编辑」未用统一样式 | `admin-console.ts#L409-L433, L505`<br>`styles.css#L1384-L1385` |
| **L-08** | **中** | **机构设置（LLM）** | 2 列表单结尾依次排列「清除密钥」「状态文案」「保存按钮」，导致 3 个异构元素在两行间不对称留白 | `admin-console.ts#L1624-L1633`<br>`styles.css#L1540-L1631` |
| **L-09** | **低** | **各模块危险按钮** | 危险动作样式不统一：删除/取消用红色 `.danger`，但停用账号/禁用设备/拒绝重置/拒绝接入仍为中性灰按钮 | `admin-console.ts#L886, L1235, L1322` |

### 3.2 关键排版故障详析

1. **L-01「账号管理」6 塞 5 错位实锤**：
   - 在 [admin-console.ts#L1236](file:///d:/desktop/aetheris/apps/viewer/src/admin-console.ts#L1236) 中，`controls.append(display, selectedRole, reviewLabel, abnormalLabel, save, toggle)` 放入了 **6 个子元素**。
   - 然而在 [styles.css#L1754-L1760](file:///d:/desktop/aetheris/apps/viewer/src/styles.css#L1754-L1760) 中，`.admin-account-controls` 定义为：
     `grid-template-columns: minmax(120px, 1fr) 140px auto repeat(2, auto);`（**仅 5 列**！）。
   - 结果第 6 个元素「停用/启用」按钮会被迫掉到第二行第 1 列（姓名输入框下方），与「保存」按钮隔开。此外，[styles.css#L1784](file:///d:/desktop/aetheris/apps/viewer/src/styles.css#L1784) 的 `.admin-account-controls input` 选择器没有排除 `[type="checkbox"]`，把复选框也套上了 `min-height: 32px; padding: 6px 8px; border: 1px solid #454b4e; background: #15181a;`。
2. **L-02「报告模板」图标缺失**：
   - [index.html#L1152](file:///d:/desktop/aetheris/apps/viewer/index.html#L1152) 使用了 `<i data-lucide="file-pen-line"></i>`，但 [main.ts#L3-L175](file:///d:/desktop/aetheris/apps/viewer/src/main.ts#L3-L175) 仅传入显式导入的图标集合给 `createIcons()`，并未包含 `FilePenLine`。运行时该 `<i>` 节点不会被替换为 SVG，导致左侧 14 个菜单项中唯独「报告模板」缺少左侧图标。
3. **L-03 与 L-04 视觉割裂与字号过小**：
   - 正常页面的标题和正文在 `11px–15px` 左右，而 **生命周期** 面板是从早期弹窗样式直接迁移进来的（[styles.css#L4396-L4533](file:///d:/desktop/aetheris/apps/viewer/src/styles.css#L4396-L4533)），列表主文字只有 `10px`，辅助信息和操作按钮只有 `9px`（小于浏览器常规最小可读字号 `12px`）；同时 3 个工具面板顶部保留了 `.admin-tool-summary` 副标题栏，与工作台统一的 `.admin-workbench-heading` 构成**双层标题栏**，浪费宝贵的纵向空间。
   - 顺带一提，历史截图（如 `11-admin-workload-report.png`）展示的还是旧版顶部横向 Tab 弹窗（工作量表单在旧截图里也曾是全宽竖排），新版已改为左侧分组侧栏，但上述 CSS 遗留问题仍存在于当前代码中。

---

## 四、信息架构（IA）重组建议

为使功能结构更贴近医院 PACS 管理员的日常运维频率与心智模型，建议将当前略显扁平的 15 个入口整合收敛为 **5 大职责域**，消除重复入口：

```mermaid
flowchart TD
    Home["1. 运维总览 (待办 / 磁盘与服务健康 / 异常告警)"]
    Home --> PeerHub["2. 设备与对端中心"]
    Home --> UserHub["3. 账号与权限中心"]
    Home --> DataHub["4. 影像与存储治理"]
    Home --> OpsHub["5. 临床配置与合规报表"]

    PeerHub --> P1["入站设备与观测采纳 (合并观测对端 + 设备管理)"]
    PeerHub --> P2["外部 PACS 检索 (分离配置抽屉与日常 C-FIND/C-MOVE)"]
    PeerHub --> P3["出站路由与监控 (合并目的地 + 拓扑监控 + 转发规则 + 失败重放)"]

    UserHub --> U1["人员账号 (联动角色与临床权限)"]
    UserHub --> U2["批量设备授权 (过滤 admin 与停用账号)"]
    UserHub --> U3["密码重置审核 & 服务账号凭证"]

    DataHub --> D1["来源异常复核 (常驻带角标或待办直达)"]
    DataHub --> D2["生命周期与 Legal Hold (补全患者信息与搜索)"]
    DataHub --> D3["DICOM 转换任务流水"]

    OpsHub --> O1["机构设置 (含本机 AE 与 LLM 测试连接)"]
    OpsHub --> O2["报告模板 (支持新建与表单化编辑)"]
    OpsHub --> O3["工作量统计 & 全院审计日志"]
```

---

## 五、分优先级整改路线图（P0 / P1 / P2）

### P0：立即修复（低成本、消除线上错位与功能 Bug）

| 优先级 | 整改项 | 涉及文件 | 具体修复方案 |
| :---: | --- | --- | --- |
| **P0-1** | 修复「账号管理」控件换行错位与 checkbox 样式污染 | `styles.css` | 将 `.admin-account-controls` 改为 `minmax(120px, 1fr) 130px auto auto auto auto`（6 列），input 样式限定为 `:not([type="checkbox"])` |
| **P0-2** | 补全「报告模板」导航图标 | `main.ts` | 从 `lucide` 导入 `FilePenLine` 并加入 `createIcons({ icons: { ... } })` |
| **P0-3** | 为 Web 模态工作台增加关闭按钮 | `index.html`, `admin-console.ts` | 在 `.admin-workbench-heading` 右侧刷新旁增加关闭按钮（独立窗口 `?mode=admin` 隐藏） |
| **P0-4** | 修复「外部 PACS」检索源错位与轮询冲刷表单 Bug | `admin-console.ts` | 在类状态中保存 `retrievalQueryState`（`sourceId/patientId/modality/from/to`）；轮询仅局部刷新 `#retrieval-jobs` 容器，不重绘上方查询表单 |
| **P0-5** | 修复「账号管理」角色切换不联动临床权限复选框 | `admin-console.ts` | 给 `selectedRole` 绑定 `change` 事件，实时更新 `review` / `abnormal` 的 `disabled` 与 `checked` 状态 |
| **P0-6** | 消除 `9px–10px` 极小字号 | `styles.css` | 将生命周期、转换任务、导航组及按钮的 `9px–10px` 统一提升至 `11px–13px`（正文最低 `12px`） |
| **P0-7** | 高危操作补全二次确认 | `admin-console.ts` | 「禁用设备」增加 `confirm` 确认框，提示其关联序列数与对端影响 |

### P1：核心医院可用性升级（补齐刚需闭环与批量效率）

| 优先级 | 整改项 | 涉及范围 | 具体改进方案 |
| :---: | --- | --- | --- |
| **P1-1** | 消灭「用户授权」N+1 串行请求与无效用户干扰 | 前后端或 `admin-console.ts` | 改用后端批量授权查询接口（或前端 `Promise.all` 并发）+ 增加 Loading 态；默认过滤 `admin` 与已停用账号；增加「全选/清空」与姓名搜索 |
| **P1-2** | 清除审批、审计与转换任务补全患者与操作人上下文 | `lifecycle.rs`, `lifecycle-panel.ts`, `transform-tasks-panel.ts` | 在清除请求、审计记录及转换任务 DTO 中补充 `patient_name`、`patient_id`、`modality`、`actor_name` 并展示 |
| **P1-3** | 接入「全院审计日志」与「Router 规则/投递重放」页面 | `admin-console.ts`, `pacs-web` | 对接已有 `/router/rules`、`/router/deliveries` 与重放接口；新增全院审计日志查询（按时间/人员/动作过滤与导出） |
| **P1-4** | 给核心列表补齐搜索、筛选与分页 | `lifecycle.rs`, `admin-console.ts`, `lifecycle-panel.ts` | 为「设备管理」「账号管理」「生命周期 → 存储」（按患者/UID/层级/Hold 筛选）增加检索与分页 |
| **P1-5** | 拆分「外部 PACS」的配置与日常检索 | `admin-console.ts` | 将检索源端口/TLS 启停折叠进“检索源配置”面板或移入设备管理，让查询表单位于首屏顶部 |
| **P1-6** | 机构 LLM 增加「测试连接」按钮 | `clinical.rs`, `admin-console.ts` | 提供后端轻量化探测接口，在保存前/后一键验证 Base URL、Model 与 API Key 是否可用 |
| **P1-7** | 报告模板支持「新建模板」与表单化编辑 | `clinical.rs`, `admin-console.ts` | 允许管理员新建模板，并提供章节/字段增删改表单，JSON 仅作高级备份视图 |

### P2：架构合并与体验精细化打磨

| 优先级 | 整改项 | 具体改进方案 |
| :---: | --- | --- |
| **P2-1** | 合并对端重复审批，修正拓扑方向语义 | 将「Router 监控」与「Router 目的地」的审批统合，避免两处“同意/批准”语义混淆；修正 `router-panel.ts` 中出站目标的拓扑侧别标记 |
| **P2-2** | 统一 3 套视觉样式，消除双标题栏与嵌套滚动冲突 | 去掉工具面板冗余 `.admin-tool-summary` 标题栏；统一圆角、卡片底色与危险按钮规范；移除内部列表固定 `max-height`，交由主内容区统一滚动 |
| **P2-3** | 丰富「运行概览」运维监控指标与「工作量」维度 | 首页增加磁盘存储水位进度条、DIMSE 监听在线状态、拉取/路由/转换失败计数卡片；工作量补充模态维度与 TAT 统计并加字段 Tooltip |
| **P2-4** | 完善设备编辑/级联删除与服务账号管理 | 支持修改设备名称/IP/模态提示；在受控关联检查后允许删除误建设备；提供外部对接服务账号管理界面 |
