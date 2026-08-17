# Task 2 代码审查 — 报告审核状态机 + 权限可配置（v0.3 模块 A + B）

- 审查者：task reviewer（会话 8d60c976-ea6c-48ed-9041-18ed113be76c）
- 审查对象：commit `0e41d52`（12 文件，+2411/-15，`task2-review.patch`）
- 需求依据：`docs/superpowers/specs/2026-08-17-report-qc-closed-loop-design.md` §2 / §4 / §5 / §9 / §10
- 审查日期：2026-08-17
- 结论：**Needs changes**（0 Critical / 4 Important / 7 Minor；修复 Important 后可合并）

---

## 一、规范符合性

| 设计条目 | 结论 | 说明 |
| --- | --- | --- |
| §4.1 状态流转 draft→submitted→under_review→signed\|draft | ✅ | 四个状态迁移全部落地（submit/start/review 三端点），条件 UPDATE + 版本号乐观锁 |
| §4.1 开关语义：开=sign 变提交审核 | ✅（超集实现） | 开关开启时 draft/amending 的 sign 路由为提交审核（204），submitted/under_review/signed 的 sign 拒绝 409 `review_required`——比设计表（仅 submitted 拒绝）更严，闸门不破，裁决 1 合理 |
| §4.1 开关关闭：直签原样 | ✅ | sign 路径逐字节未动（字节级向后兼容，有测试 `direct_sign_compatible_when_switch_off`） |
| §4.1 开关关闭时 submit 无闸门 | ❌ | 见 Important-1：开关关闭时提交 → 死锁态 |
| §4.2 DDL：institutions.review_required | ✅ | 与设计 SQL 逐字一致 |
| §4.2 DDL：diagnostic_reports 审核列 + 5 态 CHECK | ✅ | 先 DROP 旧约束再加；四列齐备 |
| §4.2 DDL：版本表 reviewed_by/at | ✅ | approve 与版本快照同事务写入；直签显式 NULL |
| §4.2 DDL：report_review_events | ✅ | 4 动作 CHECK + (report_fk, created_at) 索引 + CASCADE |
| §4.2 DDL：user_permission_grants | ✅ | PK(user_fk, permission) + `'review_report'` CHECK + granted_by/at |
| §4.2 搜索索引（0026 名下） | ⚠️ | 裁决 9 移出至 Task 3 的 0028——合理（防双写冲突），但合并时必须核对迁移编号 |
| §4.3 端点：submit 权限=WriteReport + author 本人 | ✅ | 沿用 radiologist 硬校验（临床写身份）+ DB 层 author_fk 条件 |
| §4.3 端点：review/review/start 权限=ReviewReport | ✅ | `role.can OR grant`，admin 天然拥有 |
| §4.3 approve 复用 sign 版本快照 | ✅ | 快照字段、pending_amendment_reason、工作项 completed 一致；`signed_by`=审核人语义正确 |
| §4.3 approve 来源可信门禁 | ❌ | 见 Important-2：sign 的 NOT EXISTS 门禁在 approve 缺失 |
| 硬校验：审核人≠作者 | ✅ | web 先行 403 `self_review` + DB 层兜底双保险，三端点全覆盖（有测试） |
| 硬校验：无权限 403 | ✅ | 三端点 + 队列均 403 `review_permission_required`（有测试） |
| 硬校验：submitted 被签 409 | ✅ | `review_required` 错误码（有测试） |
| 审计 4 动作 + 事件表全链路 | ✅ | ReportSubmitted/ReviewStarted/Approved/Rejected + PermissionGrantChanged；事件表写入与状态变更同事务 |
| §5.2 ReviewReport 默认不授任何角色 | ✅ | 三方一致性测试（as_str ↔ 迁移 CHECK ↔ 默认矩阵） |
| §5.2 admin 天然拥有 | ✅ | `Role::Admin => true` 不变 |
| §5.2 生效规则 role.can OR grant、仅正向 | ✅ | `effective_can_review` 实现；无负向逻辑 |
| §5.2 管理端 API 挂 admin 子树 | ✅ | 挂在 ManageUsers 守卫的 admin router 内；跨机构用户 404（owned_user） |
| §5.2 授予写审计 | ✅ | PermissionGrantChanged，选择与设计一致（有测试断言 2 条） |
| §10 测试计划：状态机/权限/开关/队列 | ✅ | 7 个集成测试覆盖全部主路径 |
| §10 测试计划：前端徽标/队列交互/管理端 | ❌ | 见 Important-4：patch 无任何前端测试文件，80 个既有测试全为存量 |

### 缺失项清单（相对 §10 测试计划与设计边界）

1. 前端测试：新徽标渲染、审核人队列交互、admin 权限开关 —— 零覆盖（§10 明确要求）。
2. approve/reject 的并发竞争、双人同时 start —— 无回归测试（SQL 层面正确，缺测试证明）。
3. 跨机构授予 404 —— 无测试（实现存在）。
4. reject 空意见 422 / approve 带意见写入事件表 —— 无测试（实现存在）。
5. 「开关关闭 + submit」死锁态 —— 无测试（因为它是缺陷，见 Important-1）。

---

## 二、问题分级列表

### Critical（0）

无。核心状态机、权限模型、双保险校验与事件留痕实现扎实，未发现数据损坏、越权或绕过校验的路径。

### Important（4）

**I-1 · 开关关闭时 submit 无闸门 → 报告死锁态（违反 §4.1「单医生环境不卡死」）**
- 位置：`crates/pacs-web/src/clinical.rs` submit_report handler（无 review_required 检查）；`crates/pacs-db/src/clinical.rs` submit_report（状态条件仅 draft/amending，不查开关）；`apps/viewer/src/report-window.ts` renderReview（「提交审核」按钮仅按 draft/amending + isAuthor 显示，不感知开关——ReportWindowContext 无 review_required）。
- 理由：开关关闭（默认）时作者点「提交审核」→ submitted。此后：sign 拒绝（需 draft/amending，409）、amend 拒绝（需 signed，`begin_report_amendment` 条件 `status='signed'`）、重提被拒（需 draft/amending）、作者自审被拒（self_review）。唯一出口是 admin 或已授权审核人 start+approve（或 reject 退回后作者再直签）。单医生/演示环境无第二人 → 报告永久卡死，直接违背设计「关闭时保留现有直签流程，单医生/演示环境不卡死」的意图。
- 建议：submit 时校验开关（关闭 → 409 或提示走直签），或前端拿不到开关时至少在后端拒绝；三选一即可。

**I-2 · approve 缺少 sign 的「来源可信门禁」，静默弱化既有签发控制**
- 位置：`crates/pacs-db/src/clinical.rs` approve_report（对比 sign_report 的 NOT EXISTS 门禁：series `source_status='trusted'` + device `status='active'` + 工作项 assignee=作者 + 设备授权存在，approve 完全没有）。
- 理由：原有 sign 保证「不可签发不可信来源/未授权设备归属的系列」。审核流下（submit→start→approve）该门禁整条缺失——不可信来源的报告可经审核直达 signed。设计 §4.3 只说 approve「复用版本快照逻辑」，未说明门禁是否继承；实现选择了静默丢弃。可能是刻意放宽（审核人验证内容而非来源），但这是既有安全属性的变更，必须由设计确认并记录。
- 建议：设计裁决「approve 是否继承来源门禁」；若继承，approve 前加等价检查；若放宽，在设计文档与 API 文档注明。

**I-3 · 开关测试污染共享测试库，既有 sign 测试存在偶发失败风险（"64/0 全绿"依赖运行顺序）**
- 位置：`crates/pacs-web/tests/report_review.rs` `sign_respects_review_switch_and_reject_loop`（置 `review_required=true` 后**不恢复**）；`crates/pacs-web/tests/report_workspace.rs` `sign_report_snapshots_is_positive` 等（直接调 `/sign`，不持 REVIEW_SWITCH_LOCK）。
- 理由：cargo test 并行跑多个测试二进制（每个测试文件一个进程），共享 `PACS_TEST_DATABASE_URL`。开关测试置 true 后不还原，与 report_workspace 的 sign 测试并发/先后执行时，sign 被路由为 submit（204 但无版本快照）→ `sign_report_snapshots_is_positive` 的版本断言失败。全新库上能否全绿取决于测试调度顺序。报告自述的测试库卫生问题只提了 legacy_unattributed，未提本项。
- 建议：开关测试结束时恢复 `review_required=false`（或改用专用机构 id=2）；sign 测试与开关测试隔离（独立库/串行）；CI 用全新库时仍建议 `--test-threads` 或按文件串行。

**I-4 · §10 测试计划的前端项缺失：新审核 UI 零测试覆盖**
- 位置：patch 全部 12 文件不含 `apps/viewer/src/*.test.ts`；report 声称的「16 files / 80 tests 全绿」均为存量测试。
- 理由：§10 明确要求「前端：徽标新状态渲染、审核人队列交互、管理端审计/工作量 tab（沿用现有 vitest 模式）」。renderReview / submitForReview / doReview / openReviewQueue / toggleReviewPermission 全部无自动化覆盖——徽标新状态渲染、作者=本人按钮隐藏、退回意见展示、admin 开关回滚逻辑均可能回归而不可见。
- 建议：至少补 report-window 的 renderReview 徽标/按钮显隐测试与 admin-console 开关测试（可沿用 report-render.test.ts 模式）。

### Minor（7）

1. **审核条对无 ReviewReport 权限的用户仍显示审核动作**（`apps/viewer/src/report-window.ts` renderReview）：前端不感知 grants，technician/未授权用户打开 submitted 报告会看到「开始审核」「待审队列」按钮，点击才 403。后端正确兜底，纯 UX 缺陷。
2. **新端点审计为 post-commit**（`crates/pacs-web/src/clinical.rs` 各 handler 经 `audit()` 写，与 sign 的 in-tx 审计不一致）：提交与审计写入之间进程崩溃会丢审计记录；事件表仍同事务留痕，合规链不破，属设计约定（best-effort）内的瑕疵。若需严格可审计，approve 的审计可并入事务。
3. **DB 层 self-review 兜底错误码不一致**（`crates/pacs-db/src/clinical.rs` start/approve/reject 返回 `DbError::Invalid` → web 422 `validation_failed`，而 web 层返回 403 `self_review`）：现实路径 web 先行拦截不可达，仅一致性瑕疵。
4. **跨机构授予 404 无测试**（`owned_user` 实现存在）。
5. **双人并发 start 无测试**（条件 UPDATE 在 READ COMMITTED 下正确——败者行锁重评估后 0 行回滚，但缺回归证明）。
6. **待审队列含作者本人报告**（`list_review_queue` 可见性=作者/设备授权/admin，作者在队列看到自己不可审的报告）：与 list_reports 口径一致，可接受，但前端未过滤，属体验噪音。
7. **队列无专用索引**：`WHERE status IN ('submitted','under_review')` + `ORDER BY submitted_at DESC` 走全表+排序；机构内报告量小可接受，量大需 `(status, submitted_at)` 索引（可归入 v0.3 后优化）。

---

## 三、⚠️ 无法从 diff 验证的项

1. **`cargo test` 64/0 / clippy 零警告 / fmt 通过** 的声明：需实际运行验证；且按 I-3，64/0 的结果本身依赖测试运行顺序，非稳定可复现。
2. **src-tauri 接线缺失**（`apps/viewer/src-tauri` 不在任务文件域）：6 个 invoke 命令不存在 → 前端审核交互在 Tauri 壳下不可达；`DiagnosticReport`/`ReportVersion` 结构体缺新字段时 serde 忽略未知字段，退回意见等展示为空——契约与字段透传无法验证。
3. **前端 80 tests**：全为存量测试（见 I-4），不验证任何新逻辑。
4. **迁移编号与并行任务冲突**：实际仓库 migrations 目录仅到 0025，Task 1（0027 audit_institution）与 Task 3（0028 search indexes）的迁移未在本仓库合并态可见；「0026 未被占用」的结论基于测试库观测，最终合并需接线人核对三个任务的迁移编号（裁决 9 关联）。
5. **`institution_review_required` 在 sign 热路径的读**（每次 sign 一次 SELECT）：开关翻转与 sign 并发时存在读旧值窗口，影响可忽略，但设计未明确开关变更的生效时点语义。

---

## 四、实现者 9 个裁决评审

| 裁决 | 评审 |
| --- | --- |
| 1. sign 路由=提交审核（开关开） | ✅ 合理：字面要求只拒 submitted，但允许 draft 直签会让闸门形同虚设；「draft/amending→提交、submitted/under_review→409」是正确的最小完备实现，开关关闭时字节级兼容。注意点：sign 的 204 语义对旧客户端是静默行为变化（前端不知开关，报告 Concerns 已列），建议 README/api-reference 标注「开关开启时签发按钮=提交审核」；且与 I-1 同根（前端不感知开关）。 |
| 2. amend 联动（submit 接受 amending） | ✅ 合理：DB 层接受 ('draft','amending') 是自然超集，行为与 §4.1 流程图一致（修订完成 → submitted → 审核），未动既有 amend/draft 逻辑。 |
| 3. submit 接受 amending | ✅ 同上，文档注明即可。 |
| 4. submit 正文非空校验 | ✅ 防御性扩展，合理（空报告送审无意义），与 sign 同口径。 |
| 5. lib.rs re-export | ✅ 编译必需，仅新增 9 个导出，未触碰既有导出，风险可控。 |
| 6. routes.rs 未改 | ✅ 核实：routes.rs 是 DICOMweb 路由文件，临床路由本就全部定义在 clinical.rs::routes()；新端点按「只追加路由行」意图加入 clinical.rs，未动 DICOMweb 侧，符合「只追加」。 |
| 7. 队列入口取舍 | ✅ 合理：队列 API 完整落地（含可见性口径一致）；前端受 index.html/worklist.rs 禁用域限制用抽屉概览呈现，审核人从主窗打开报告可完成闭环，属有据的范围裁剪。 |
| 8. 审核开关仅 DB 配置 | ✅ 符合 v0.5 边界（机构管理 CRUD 不在本轮）。 |
| 9. 搜索索引移出 0026 | ✅ 合理（模块 D 并行用 0028，防双写冲突）；**必须**由接线人在合并时核对 Task 3 迁移编号，避免合并冲突或编号断裂。 |

---

## 五、代码质量核查结论

- **状态机并发安全**：✅ 条件 UPDATE + 版本号乐观锁设计正确。submit 由「版本号一致 + 状态 ∈ (draft, amending)」双条件防重；start/approve/reject 由 `status=` 条件在 READ COMMITTED 行锁重评估下天然防并发（败者 0 行回滚）；版本号 `MAX+1` 在事务内计算、败者回滚不产生空洞/冲突。
- **approve 复用 sign 快照**：✅ 同事务（状态更新→快照插入→工作项 completed→事件写入→commit），失败全回滚；`signed_by`=审核人语义清晰；I-2 门禁缺失除外。
- **权限校验位置**：✅ web 层 403（effective_can_review 先行）+ DB 层兜底均真实存在；grants 查询每请求 1 次 EXISTS，无性能问题。
- **SQL 参数化**：✅ 全部 bind 参数，无拼接。
- **越权面**：✅ 所有查询带 institution_id；跨机构用户授予 404；白名单三方一致（测试对照）。
- **事件表与状态变更同事务**：✅ 四个 DB 函数均在 tx 内写 events。
- **前端安全**：✅ reject 意见与队列信息全部 `textContent` 渲染，无注入面；新状态徽标内联配色（styles.css 不在改动域，有说明）。
- **审计**：4 动作 as_str + 枚举唯一性测试 + 事件表短名对照测试（防改名串位），质量高。

---

## 六、质量结论

**Needs changes**

- Critical：0
- Important：4（I-1 开关关闭 submit 死锁态、I-2 approve 来源门禁缺失、I-3 开关测试污染共享库、I-4 §10 前端测试缺失）
- Minor：7

核心状态机、权限模型、双保险校验、事件留痕与集成测试是高质量的（并发安全论证成立、SQL 参数化与越权面控制到位、裁决 1/6/7 等关键取舍合理）。4 个 Important 中 I-1、I-2 属功能/语义缺口需实现者与设计确认后修复，I-3、I-4 属测试与 CI 稳定性，修复后即可合并；Minor 可随 v0.3 后续任务消化。
