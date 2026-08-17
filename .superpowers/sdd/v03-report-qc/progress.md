# SDD ledger — plan: v0.3 报告质控闭环（2026-08-17-report-qc-closed-loop-design.md）

BASE: 256dd35（设计文档已入 main）

## 任务分解（并行 wave）
- Task 1 (feat/audit-chain): Phase 0 审计补链 — 迁移 0027
- Task 2 (feat/review-perm): 权限可配置+审核状态机后端 — 迁移 0026
- Task 3 (feat/search-v1): 搜索增强 v1 — 迁移 0028
- Task 4 (feat/b1-sync): B1 跨序列同步接线（既有待办穿插）
- Task 5 (feat/workload): 工作量统计 — 依赖 Task 2，wave 2（迁移 0029 备用）

## 合并顺序：Task2 → Task1 → Task3 → Task4 → Task5

## Task 1 状态（2026-08-17）
- 实现 DONE：3755691/d44c4f8/7783836（3 commits），测试全绿，报告 task1-report.md
- reviewer 已派出（b00130f3）
- 遗留缺口：src-tauri 未接线 audit_log_get（remote.rs + commands.rs + main.rs invoke_handler），收尾时补
- 注意：迁移 0027 加了 SET DEFAULT 1（record() 不写 institution_id 的兼容决策）

## Task 2 状态（2026-08-17）
- 实现 DONE：0e41d52（1 commit），测试全绿（cargo test 64/0、clippy 零警告、前端 80/80），报告 task2-report.md
- 遗留缺口：src-tauri 未接线 6 个新命令（submit_report/start_report_review/review_report/list_review_queue/list_user_permission_grants/set_user_permission_grant + remote.rs 结构体补字段），收尾时补
- 注意：迁移 0026 只含模块 A+B DDL；搜索索引归 Task 3（观测到测试库已有 version 28「search indexes」），合并时确认编号
## Task 1 审查裁决（2026-08-17）
- Reviewer：0 Critical / 4 Important / 5 Minor；规范符合性 3.5/4
- Ruling: C-FIND 审计在范围内（设计 §6.1 权威）→ fix round 1 补做
- Ruling: I-2 record() 无机构信息 → v0.5 技术债登记（SET DEFAULT 1 的跨租户归属债）
- Ruling: I-3 服务账号导出不写用户审计 → 合理（ApiScope 中间件，无用户身份），确认不修
- Ruling: I-4 测试断言弱 + 5 Minor → 收尾统一增强，延后
- 放行条件：C-FIND 补做后 re-review → Approved

## Wave 1 状态快照（2026-08-17）
- Task 1: 实现 DONE（3 commits），review 0C/4I/5M，C-FIND 缺口 fix round 1 进行中
- Task 2: 实现 DONE（0e41d52，+2411/-15），reviewer 8d60c976 审查中
- Task 3: 实现 DONE（0283a9f，+1563/-50），reviewer 8f493bf3 审查中
- Task 4: 已合并 main（9544a10）
- 三个任务共同遗留：src-tauri 接线（Task1 audit_log_get / Task2 6命令 / Task3 已自接 list_patient_filter_options）
- 共同环境债：共享 pacs_test 库重复跑全量 → admin_console device_registration 测试假失败（LIMIT 100），各任务已用独立库验证

## Task 2 审查裁决（2026-08-17）
- Reviewer：0 Critical / 4 Important / 7 Minor；规范符合性高，9 裁决全合理
- Ruling: I-1 submit 死锁态 → 必修（开关关闭 submit 409，web+DB 双闸门）
- Ruling: I-2 approve 来源门禁 → 必修（继承 sign 的 trusted/active/assignee/授权检查，不静默放宽既有安全属性）
- Ruling: I-3 测试污染 → 必修（开关测试恢复 review_required=false）
- Ruling: I-4 前端测试缺失 → 延后收尾（无 jsdom 基建，与 Task1 I-4 合并处理）
- Ruling: Minor 7 项 → 全部延后（队列索引归 v0.3 后优化）

## Task 1 fix round 1（2026-08-17）
- C-FIND 审计已补：b58e5fd（store_handler.rs::PacsStoreHandler::find 落点，username=calling_ae_title，detail 与 QIDO 口径一致，含单测）
- 待 scoped re-review（task1-fix-recheck.patch）
- 环境债：qido_interop 6 个 curl 测试失败为既有问题（stash 后同样失败，本机 curl 8.7.1 SecureTransport），不阻塞

## Task 3 状态（2026-08-17）
- 实现 0283a9f → 审查 Approved（有条件）0C/2I/9M → fix f45cc2f（删冗余 btree 索引 + keyset 注释）
- ✅ 已合并 main（aebad2f）
- Ruling: /patients/filter-options 不写 QueryImages 审计（仅下拉候选，非合规查询行为）
- Minor 9 项延后

## Task 1 状态（2026-08-17）
- 实现 3755691/d44c4f8/7783836 → 审查 0C/4I/5M → fix b58e5fd（C-FIND 审计）→ re-review ✅ 放行
- §6.1 QueryImages 三调用点（QIDO/Viewer/C-FIND）3/3 闭环；ExportImages/RetrieveImages 已落地
- 合并顺序：Task2 先合（交叉文件 audit.rs/clinical.rs，后者先入 main 减少冲突）→ Task1 后合
- 遗留：新单测需 CI 实跑确认（本机无 env 走 skip）；SET DEFAULT 1 债 v0.5
- Task 2 fix round 1（审查 I-1/I-2/I-3）：68eb77d，测试 66/0（全新库）+ pacs-web 连续 3 次 26/0 无偶发；I-4 前端测试裁决延后
