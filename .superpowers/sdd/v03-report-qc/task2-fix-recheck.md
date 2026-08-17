# Task 2 fix round 1 定点复核（scoped re-reviewer）

- 复核者：scoped re-reviewer（会话 59fc24a1-fcfc-41eb-b562-711e2b12474b）
- 复核对象：fix commit `68eb77d`（`task2-fix-recheck.patch`，4 文件 +476/-68），在 `wt-review` worktree 上对原审查结论（0 Critical / 4 Important / 7 Minor）中 3 项必修（I-1/I-2/I-3）的定点复核
- 验证方式：patch 与 commit diff 逐字节一致（`diff` 零差异）；对照 worktree 实际源码逐行核对；本地 Postgres（127.0.0.1:5433/pacs_test_review）真实跑测
- 结论：**3 项必修全部 ADDRESSED，未引入新破坏，无并行任务文件域冲突；可以合并**

---

## 一、I-1 开关关闭时 submit 无闸门 → 死锁态：**ADDRESSED** ✅

复核点逐条核实（均在 `crates/pacs-db/src/clinical.rs` 与 `crates/pacs-web/src/clinical.rs`）：

| 复核点 | 证据 | 结论 |
| --- | --- | --- |
| 开关关闭时 submit 409 | DB 层 `submit_report`（clinical.rs:1132-1142）事务内首查 `institutions.review_required`，为 false 即返回新变体 `DbError::ReviewNotRequired("机构未启用审核流程，请直接签发")`；web 层 `/submit` handler（clinical.rs:1176-1187）先行调 `institution_review_required`（clinical.rs:1106-1115，fetch_optional+NotFound），关闭即 409 | ✅ 真实存在 |
| 报告保持 draft 可直签 | 开关门禁在状态 UPDATE 之前、同一事务内，`?` 早退后 tx 未 commit 即 drop → 回滚，状态无变化 | ✅ |
| 开关开启时 submit 正常 | 门禁只拦关闭态；`submit_start_approve_full_flow` 等 5 个走审核流程的测试全部 submit→200 | ✅ |
| 错误码语义 | 新增 `DbError::ReviewNotRequired`（pacs-db/lib.rs:125-127）；web `ApiError::db` 映射（pacs-web/clinical.rs:1399-1403）→ `409 review_not_required`；web 先行拦截同样 `409 review_not_required`，双层错误码一致 | ✅ 专用错误码，非复用 state_conflict |
| web+DB 双校验都真实 | web 层为 UX 先行拦截，DB 层为权威兜底（TOCTOU 由 DB 层兜住），两者代码均存在且有新测试覆盖 | ✅ |
| 回归测试 | 新测试 `submit_rejected_when_switch_off`（report_review.rs:1299-1365）：断言 409 + `body["error"]["code"]=="review_not_required"` + DB 状态仍 `draft` + 随后直签 204——四项断言均为真断言 | ✅ |

## 二、I-2 approve 缺少来源可信门禁：**ADDRESSED** ✅

复核点逐条核实（`crates/pacs-db/src/clinical.rs`）：

- **ensure_trusted_origin（clinical.rs:986-1012）与 sign 原 NOT EXISTS 逐字等价**：与原查询（0e41d52 版，已用 `git show` 取原文核对）逐条比对——
  - join 结构完全一致：`diagnostic_report_series → series → dicom_devices → diagnostic_work_items`（INNER JOIN）
  - 四条件逐一对应：`se.source_status<>'trusted'`、`d.status<>'active'`、`w.assignee_fk<>$3`、`NOT EXISTS(user_device_grants g WHERE g.user_fk=$3 AND g.device_fk=d.id)`
  - 参数化等价：原 `rs.report_fk=r.id`（外层 `r.id=$1`）→ 新 `rs.report_fk=$1`；原 `w.institution_id=r.institution_id`（外层 `r.institution_id=$2`）→ 新 `w.institution_id=$2`；`$3=author_id` 两边一致
  - 语义翻转等价：原 `WHERE ... AND NOT EXISTS(违规)`（命中则无行）；新 `SELECT EXISTS(违规)`（命中则 violates=true→Err）。包含 work item 缺失（INNER JOIN 无行 → 不违规）的边界行为两边一致
- **sign 行为未变（回归风险核查）**：`sign_report`（clinical.rs:1014-1091）拆为「行抓取（id/institution/author/revision/status 条件）→ ensure_trusted_origin → 正文非空」，错误优先级与原一致（来源违规仍先于正文空校验报 Conflict）；来源违规时原报「报告版本已变化或不可签发」、现报「报告来源不可信…」，同为 `DbError::Conflict` → web `409 state_conflict`，仅文案更准确；全仓测试无一断言旧文案（已 grep 确认）→ 非破坏性变化
- **approve 拒绝时状态保持、无版本快照、无事件污染**：门禁调用点（clinical.rs:1265）在 author≠reviewer 硬校验之后、状态 UPDATE（1272）/版本快照插入（1292）/工作项 completed（1313）/approved 事件插入（1320）**之前**；早退即 tx 回滚 → 状态保持 under_review、零快照、零事件
- **回归测试**：新测试 `approve_rejects_untrusted_source`（report_review.rs:1369-1487）：完整 submit→start→under_review 后把序列置 `source_status='needs_review'`，approve→断言 409 + 状态仍 `under_review` + 版本表 count=0。测试用的是真实门禁触发路径（不是绕路构造）

## 三、I-3 开关测试污染共享测试库：**ADDRESSED** ✅

复核点逐条核实（`crates/pacs-web/tests/report_review.rs`）：

- **专用机构隔离彻底**：`review_institution`（report_review.rs:740-749）`INSERT ... ON CONFLICT (code) DO UPDATE ... RETURNING id`，`institutions.code` 有 UNIQUE 约束（0001_imaging.sql:23）→ 幂等自建机构合法；7 个走审核流程的测试各自使用唯一 code（review-flow/self/noperm/switch/grant/queue/untrusted），互不共享机构
- **institution 1 默认关闭不变量**：仅 `direct_sign_compatible_when_switch_off` 与 `submit_rejected_when_switch_off` 用 institution 1，两者均防御式置 false；**没有任何测试把 institution 1 置 true**（grep 全仓确认）；删 `REVIEW_SWITCH_LOCK`（原 165-166 行）后无任何并发翻转源
- **无偶发实证**：本地 Postgres（pacs_test_review，migrations 至 0026 已应用）独立复跑——

  | 轮次 | 结果 |
  | --- | --- |
  | report_review 单独 | 9/9 ✅（含 2 个新测试） |
  | 全量 `cargo test -p pacs-web` 第 1 次 | 66/0 ✅ |
  | 第 2 次 | 66/0 ✅ |
  | 第 3 次 | 66/0 ✅ |

  连续 3 次全绿，无偶发（报告声称 26/0——实测本 crate 为 44 单测 + 22 集成 = 66，计数口径不同但「连续多次无偶发」结论被独立验证，且更强）。注：跑测前需对本地测试库补 ACL（`_sqlx_migrations`/业务表属主为 sunyulin，GRANT 给 pacs 后正常），与代码无关。
- **跨二进制隔离**：report_workspace.rs 等其余测试文件零 `review_required`/审核端点引用（grep 确认），institution 1 上的 sign 测试不再受开关翻转影响

## 四、I-4 前端测试：按裁决延后（未在 fix 范围，行为一致）

fix commit 仅动 4 个后端文件，未触碰 `apps/viewer`。与原审查「按裁决延后（无 jsdom 基建）」一致，不阻塞本轮。

## 五、fix 是否引入新破坏：**未发现** ✅

- **共享函数抽取回归**：见第二节——SQL 逐字等价、错误码不变、测试无旧文案依赖；`ensure_trusted_origin` 使用 `fetch_one(&mut **tx)` 与调用方同一事务，READ COMMITTED 下逐语句快照使来源检查反而更新鲜，无弱化
- **新 DbError 变体编译面**：pacs-web 各 `ApiError::db` 匹配均有 `other =>` 兜底（clinical.rs:1409、transformations.rs:932 等），无穷尽匹配断裂；crate 已实际编译通过
- **测试助手签名变更**：`token()`/`setup_claimed_series()`/`set_review_required()` 改签仅限 report_review.rs 文件内，其他测试二进制不受影响
- **新测试均真断言**：I-1 四项断言、I-2 三项断言全部指向真实行为，非空断言

## 六、与并行任务文件域冲突：**无** ✅

fix 改动文件：`pacs-db/src/clinical.rs`、`pacs-db/src/lib.rs`（仅 DbError 枚举区）、`pacs-web/src/clinical.rs`、`pacs-web/tests/report_review.rs`。

与 Task 1（wt-audit，4 提交）文件域比对：
- 交叉文件 `pacs-web/src/clinical.rs`：Task 1 改动区为 `routes()` 的 audit_routes merge（~L33）与 `audit()` 助手提取（~L986）；fix 改动区为 submit handler 门禁（~L1176）与 `ApiError::db`（~L1399）——hunk 无重叠，3-way merge 预期干净
- 交叉文件 `pacs-db/src/lib.rs`：Task 1 为 `pub mod audit`（~L16）与 `pub use audit::…`（~L149）；fix 为 DbError 枚举新变体（~L125）——无重叠
- fix 未触碰 Task 1 任何核心域文件（audit.rs / qido.rs / wado.rs / transfers.rs / worklist.rs / routes.rs / 0027 迁移 / admin-console.ts）

## 七、非阻塞观察（不改即可合并）

1. `approve_rejects_untrusted_source` 未直接断言 `report_review_events` 无 approved 行——因事件插入与状态更新同事务，状态未变+版本为 0 已足以证明事件不存在（事务原子性），属可接受
2. `submit_report` DB 门禁用 `fetch_one`（机构缺失时映射为 sqlx RowNotFound→500）而 `institution_review_required` 用 `fetch_optional`→404：实际路径机构必然存在且 web 层先行拦截，纯一致性瑕疵
3. 计数口径：报告「26/0」实测为 66 测试（44 单测+22 集成），不影响结论

---

## 结论

- I-1 **ADDRESSED**：DB+web 双校验真实，关闭时 409 `review_not_required` 且报告保持 draft 可直签，开关开启时 submit 正常，有真断言回归测试
- I-2 **ADDRESSED**：`ensure_trusted_origin` 与 sign 原 NOT EXISTS 逐字等价（四条件全对应），sign 行为无回归；approve 在状态/快照/事件写入前被门禁拦截，拒绝时状态保持、无版本、无事件
- I-3 **ADDRESSED**：专用机构隔离彻底（institution 1 默认关闭不变量成立），删锁后独立验证连续 3 次全量 66/0 无偶发
- 新破坏：**无**；并行文件域冲突：**无**
- 复核结论：**可以合并**（I-4 前端测试按裁决延后；Minor 项不在本轮 fix 范围）
