# Task 2 报告 — 报告审核状态机 + 权限可配置（feat/review-perm，设计文档模块 A + B）

日期：2026-08-17
实现者：implementer（会话 e4de00e7-ef3d-4f8d-9a53-372ae0630ae0）
工作目录：`/Users/sunyulin/Documents/vscode/remote_pacs/.superpowers/sdd/v03-report-qc/wt-review`
依据：`docs/superpowers/specs/2026-08-17-report-qc-closed-loop-design.md` §2 / §4 / §5 / §9 / §10

## 状态：DONE

## Commit

- `0e41d52` feat(review): 报告审核状态机 + 权限可配置（设计文档模块 A+B）（12 文件，+2411/-15）

## 测试一行摘要

- `cargo test -p pacs-web -p pacs-db -p pacs-auth`：**64 passed / 0 failed**（全新测试库，含 7 个新增审核状态机集成测试）
- `cargo clippy -p pacs-web -p pacs-db -p pacs-auth --all-targets -- -D warnings`：**零警告**
- `cargo fmt --all --check`：通过
- `cd apps/viewer && npm test`：**16 files / 80 tests 全绿**；`tsc --noEmit` 干净

## 改了什么

### 1. 迁移 `crates/pacs-db/migrations/0026_report_review_workflow.sql`（§4.2 + §5.2 全部 DDL）

- `institutions.review_required BOOLEAN NOT NULL DEFAULT false`（机构级审核开关）
- `diagnostic_reports`：`submitted_at` / `reviewer_fk` / `reviewed_at` / `review_comment`；**先 DROP 旧 CHECK 再加** 5 态 `('draft','submitted','under_review','signed','amending')`
- `diagnostic_report_versions`：`reviewed_by` / `reviewed_at`（approve 与版本快照同事务写入，保持「签发即不可变」）
- `report_review_events`（全链路留痕）：`action CHECK ('submitted','review_started','approved','rejected')` + `(report_fk, created_at)` 索引
- `user_permission_grants`：PK(user_fk, permission)，`permission CHECK ('review_report')`，`granted_by/granted_at`
- 未含模块 D 搜索索引（§9 虽把搜索索引列在 0026 名下，但模块 D 是并行任务 3，由其迁移 0028 承载，避免双写冲突——见「裁决与偏离」）

### 2. 权限可配置（模块 B，`crates/pacs-auth/src/{model.rs, repository.rs}`）

- `Permission::ReviewReport`（`as_str() == "review_report"`）；**默认矩阵不授给任何角色**，admin 经 `Role::Admin => true` 天然拥有；`Permission::as_str` 为新增方法（原有 `roles()` 硬编码表补一行展示）
- `repository.rs`：`list_permission_grants` / `grant_permission`（ON CONFLICT DO NOTHING 幂等）/ `revoke_permission` / `has_permission_grant`；生效规则 `role.can(p) OR EXISTS(grant)`，仅正向授予
- 管理端 API（挂 admin 子树，ManageUsers 权限）：`GET/POST/DELETE /admin/…/users/{user_id}/permission-grants/{permission}`，权限位白名单校验（现仅 `review_report`），跨机构用户 404；授予/撤销写 `PermissionGrantChanged` 审计（设计文档拍板选后者）
- 一致性测试：`review_permission_is_grant_only_and_matches_migration`（as_str ↔ 迁移 CHECK 白名单 ↔ 默认矩阵）

### 3. 审核状态机（模块 A，`crates/pacs-web/src/clinical.rs` + `crates/pacs-db/src/clinical.rs`）

| 端点 | 动作 | 权限 | 校验 |
| --- | --- | --- | --- |
| `POST /reports/{id}/submit` | draft/amending → submitted | radiologist（沿用临床硬校验）+ author 本人 | 正文非空（与 sign 同口径）；revision 乐观锁 |
| `POST /reports/{id}/review/start` | submitted → under_review | ReviewReport 生效权 | 审核人≠作者（web 先行 403 `self_review` + DB 兜底）；状态条件更新天然防两人同时审 |
| `POST /reports/{id}/review` | body `{action: approve\|reject, comment?}` | ReviewReport 生效权 | 审核人≠作者；仅 under_review 可操作；approve 正文非空沿用 sign 逻辑；reject 意见必填 |
| `GET /reports/review-queue` | 待审队列 | ReviewReport 生效权 | 可见性与 list_reports 一致（作者/设备授权/admin） |

- 状态流转全部**条件 UPDATE + revision 乐观锁**（状态本身即「谁在操作」的锁）；每次流转 revision+1
- approve：复用现有 sign 版本快照逻辑，事务内写 `reviewed_by/reviewed_at`；`signed_by` 语义不变（执行签发动作的医师=审核人）；工作项置 completed
- reject：回 draft + 写 `review_comment`（最近一次退回意见）；**不产生版本快照**（事件表独立留痕）；重新 submit 清空 review_comment、reviewer_fk 保留最近审核人留痕
- `report_review_events`：四个动作全量写入（谁提交/谁开始审/谁通过/谁退回、何时、意见）
- 审计：`ReportSubmitted` / `ReportReviewStarted` / `ReportApproved` / `ReportRejected` 四动作 + as_str，各端点写审计（`audit.rs` 只做新增，未删改任何现有内容——并行 Task 1 的 ExportImages 不受影响）
- sign_report 开关联动（见裁决 2）

### 4. 前端（`apps/viewer/src/`）

- `report-window.ts`：
  - 徽标新增「待审核」（橙）/「审核中」（紫）两态，沿用 `data-status` 徽标体系；新状态无 CSS 类，内联配色（styles.css 不在改动域）
  - 作者视图：draft/amending 显示「提交审核」按钮；被退回时展示 `review_comment` + 修订后重新提交；submitted/under_review 显示等待文案
  - 审核人视图：submitted →「开始审核」；under_review →「审核通过 / 退回修改」+ 意见输入框；**作者=本人时动作禁用**（前端提示 + 后端 403 双保险）
  - 「待审队列」抽屉概览（`listReviewQueue`）：患者/检查/作者/状态列表
  - 审核条 UI 动态创建（index.html 不在改动域）
- `admin-console.ts`：用户授权 tab 每行加「审核权限」开关（`setUserPermissionGrant`，失败回滚勾选）
- `api.ts`：`submitReport` / `startReportReview` / `reviewReport` / `listReviewQueue` / `listUserPermissionGrants` / `setUserPermissionGrant`
- `types.ts`：`DiagnosticReport` 增 4 字段 + 5 态联合；`ReportVersion` 增 reviewed_by/at；新增 `ReviewQueueEntry`

## 裁决与偏离（歧义裁决原则：以设计文档为权威，最小改动、向后兼容）

1. **开关开启时 sign_report 的语义**（任务原文「对 submitted 报告拒绝」）：字面只要求 submitted 被拒，但开关若允许 draft 直签则审核闸门形同虚设。裁决：开关开启时 **draft/amending 的 sign 路由为提交审核**（204，与 /submit 同路径，保证修订后重新走审核、旧客户端不破坏），**submitted/under_review 的 sign 拒绝 409 `review_required`**；开关关闭时 sign 行为与原实现逐字节一致（向后兼容）。测试同时覆盖两条路径。
2. **amend 联动**（任务允许的成本取舍）：未新增独立 amend→submitted 分支；`submit_report` 的 DB 层直接接受 `('draft','amending')` 两态，开关开启时修订完成后经 sign 路由自动进入 submitted→审核，**行为与设计 §4.1 流程图一致**，且未改动现有 `begin_report_amendment` / `update_report_draft` 任何逻辑。
3. **submit 端点**：设计表只写 draft→submitted；DB 层接受 draft/amending（superset，文档注明），对 amending 提交是同一提交动作的自然扩展。
4. **submit 正文非空校验**：设计只在 approve 明确要求；submit 增加同口径校验（避免空报告送审），属防御性扩展。
5. **`crates/pacs-db/src/lib.rs` 被改**：不在允许清单，但仅新增了 9 个新函数的 re-export（pacs-web 调 `pacs_db::submit_report` 等编译必需），未触碰任何既有导出/逻辑。
6. **`crates/pacs-web/src/routes.rs` 未改**：临床路由全部定义在 `clinical.rs::routes()`（routes.rs 是 DICOMweb 路由文件），新端点按「只追加路由行」的意图直接加在 clinical.rs，未动 routes.rs。
7. **待审队列入口取舍**：队列 API 完整落地；前端以报告窗抽屉「待审队列」概览呈现（受改动域限制，index.html 不能加按钮、主窗 worklist 属 worklist.rs 禁用域，无法实现跨检查导航）。审核人从主窗选择对应检查打开报告窗即可完成审核。
8. **审核开关管理 UI**：`review_required` 仅 DB 配置（SQL），无管理 API/UI（机构管理 CRUD 属 v0.5，设计未要求本轮做）。
9. **search 索引归属**：§9 将搜索索引列在 0026，但模块 D 为并行任务 3 且已使用迁移 0028（测试库观测到 version 28「search indexes」）；为避免双写冲突，0026 只含模块 A+B DDL。合并时需确认 Task 3 迁移编号。

## 遗留缺口 / 需要接线人处理

- **src-tauri 未接线**（`apps/viewer/src-tauri/{remote.rs, commands.rs, main.rs}` 不在本任务文件域）：前端 api.ts 已按 `invoke` 契约写死 6 个命令名，需在 src-tauri 补：
  - `remote.rs`：`submit_report` / `start_report_review` / `review_report` / `list_review_queue` / `list_user_permission_grants` / `set_user_permission_grant`（HTTP 调 `api/v1/reports/{id}/submit`、`/review/start`、`/review`、`/reports/review-queue`、`/users/{id}/permission-grants/review_report`）
  - `commands.rs` + `main.rs invoke_handler`：同名 Tauri 命令；`DiagnosticReport`/`ReportVersion` 结构体补 `submitted_at/reviewer_id/reviewed_at/review_comment`（前端类型已就绪，缺字段时 serde 忽略未知字段不报错，但退回意见等展示为空）
  - 接线前前端审核交互不可达（徽标/状态流转依赖 status 字段，该字段经 remote.rs 已透传，**状态徽标与按钮显隐已可用**；意见展示等字段需补结构体）
- 测试库卫生：共享测试库会积累 `legacy_unattributed` 序列（>100 行后 `admin_console` 既有测试因 list_series_sources LIMIT 100 失败）——**既有测试设计问题，非本任务回归**；全新库验证 64/0 全绿。CI 建议每次用全新库。

## Concerns

- 审核权是权限位判断（`role.can OR grant`），不强制审核人角色=radiologist：admin 天然可审（设计明确）；如后续要「仅 radiologist 可审」需在 handler 加角色硬校验（与「报告仅 radiologist 可写」同模式）。
- 开关开启时若作者误点「签发」，会静默变成提交审核（204）——前端未显示开关状态（ReportWindowContext 不含 review_required，src-tauri 域）；如需要可后续把 review_required 并入上下文或报告对象。
- `review_comment` 在重新 submit 时清空：历史退回意见仍在 report_review_events 可追溯（设计意图）；如产品想要「最近 N 次退回意见」展示，需另查事件表。

---

# Fix Round 1（2026-08-17，审查意见 I-1 / I-2 / I-3；I-4 登记延后）

## Commit

- `68eb77d` feat(review): fix round 1 — submit 开关门禁 + approve 来源可信门禁 + 测试机构隔离（4 文件，+476/-68）

## 修复内容

### I-1 submit 死锁态（必修）
- **问题**：开关关闭（默认）时作者 submit → submitted 后 sign/amend/重提全拒，单医生环境报告永久卡死，违反设计 §4.1「单医生环境不卡死」。
- **修法**：`crates/pacs-db/src/lib.rs` 新增 `DbError::ReviewNotRequired(String)`；`submit_report`（DB 层）事务开头查 `institutions.review_required`，关闭即拒绝；web `/submit` handler 先行同语义校验（`ApiError::db` 映射 409 `review_not_required`）——**web 层与 DB 层双保险，错误码一致**。
- **新增测试** `submit_rejected_when_switch_off`（`crates/pacs-web/tests/report_review.rs`）：开关关闭 submit → 409 `review_not_required`、报告保持 draft、随后直签 204（不死锁）。

### I-2 approve 来源可信门禁（必修）
- **问题**：approve_report 缺失 sign_report 的来源可信门禁（source trusted + device active + 工作项 assignee=作者 + 设备授权），不可信来源报告可经审核直达 signed。
- **修法**：抽公共 `ensure_trusted_origin(tx, report_id, institution_id, author_id)`（与 sign 原 NOT EXISTS 逐字等价），**sign_report 与 approve_report 共用**（sign 内联门禁移出、approve 新增调用）；违反返回 409 Conflict「报告来源不可信或工作项未归属作者」。裁决依据：设计 §4.3 只说复用版本快照，未放宽来源控制——既有安全属性不静默变更。
- **新增测试** `approve_rejects_untrusted_source`：全流转至 under_review 后 SQL 置 `source_status='needs_review'`，approve → 409、报告保持 under_review、无版本快照。

### I-3 测试污染（必修）
- **问题**：`sign_respects_review_switch_and_reject_loop` 置 review_required=true 后不恢复，与 report_workspace 的 sign 测试共享库并发时偶发失败。
- **修法**：**专用机构隔离**——新增 `review_institution(pool, code)`（INSERT … ON CONFLICT (code) DO UPDATE … RETURNING id，自建机构，不依赖测试库预置机构）；所有走审核流程的测试（submit_start_approve_full_flow / reviewer_cannot_be_the_author / review_without_permission_is_denied / admin_grant_toggles_review_permission / review_queue_lists_pending_reports / sign_respects_review_switch_and_reject_loop / approve_rejects_untrusted_source）全部改用专用机构 + 开关开启；institution 1 保持默认关闭（direct_sign / submit_rejected_when_switch_off 用 1，防御式置 false）。删除 REVIEW_SWITCH_LOCK。
- **验证**：同一测试库连续 3 次 `cargo test -p pacs-web` 全绿（26 passed / 0 failed ×3），无偶发失败。

### I-4 前端测试（裁决延后，本轮不修）
- 项目前端无 jsdom 基建（与 Task 3 一致）；§10 前端测试项登记收尾统一增强（报告窗状态机交互、管理端开关交互），本轮不补。✅ 接受裁决。

## 命令输出（验证）

```
$ cargo test -p pacs-web -p pacs-db -p pacs-auth   # 全新测试库
TOTAL passed: 66 failed: 0

$ for i in 1 2 3; do cargo test -p pacs-web ... done   # 同一库连续 3 次（I-3 验证）
=== run 1 === passed: 26 failed: 0
=== run 2 === passed: 26 failed: 0
=== run 3 === passed: 26 failed: 0

$ cargo clippy -p pacs-web -p pacs-db -p pacs-auth --all-targets -- -D warnings
Finished `dev` profile — 零警告

$ cargo fmt --all --check   # 通过
$ cargo check -p pacsd      # 通过（clinical_routes 集成无损）
```

## 覆盖测试文件

- `crates/pacs-web/tests/report_review.rs`（新增 2 个测试 + 全量机构隔离改造，共 9 个集成测试）

## Minor 7 项

全部登记延后（队列索引归 v0.3 后优化等），本轮不修——见审查意见。
