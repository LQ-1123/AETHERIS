# Task 1 代码审查 — v0.3 Phase 0 审计补链（feat/audit-chain）

审查者：task reviewer（会话 b00130f3-746c-4cb5-ae9a-727c706a4b76）
日期：2026-08-17
依据：`docs/superpowers/specs/2026-08-17-report-qc-closed-loop-design.md` §6（审计补链）/ §4.2（迁移编号）；`task1-report.md`；`task1-review.patch`（1324 行）
验证手段：patch 全文审读 + 对照 `wt-audit` worktree 源码抽查（`record()` INSERT、DIMSE C-FIND 实现、transfers sources 口径、worklist 分页口径、权限矩阵、迁移编号跨 wave 核对）；`cargo check -p pacs-web -p pacs-db -p pacs-auth --all-targets` 在 wt-audit 实际跑通（8.2s，零警告）。未重跑全量测试（依赖真实 DB），测试结果以实现者报告为准。

---

## 一、规范符合性

### §6.1 三大欠账修复情况

| 欠账 | 结论 | 说明 |
| --- | --- | --- |
| `QueryImages` 审计接入 | ⚠️ 部分（2/3） | QIDO-RS（`routes.rs::execute`，detail 含条件摘要+result_count+wildcard）✅；Viewer 病人列表（`worklist.rs::patients`）✅；**DIMSE C-FIND ❌ 未接入**（见 Important-1） |
| `RetrieveImages` 审计接入 | ✅ | WADO-RS 三条（instance/metadata/frames），detail 含 study/series/sop 层级 + 对象计数（frames 取请求帧数） |
| `ExportImages` 新动作 | ✅ | 枚举 + `as_str("export_images")` + `action_names_are_distinct` 测试数组同步；接入 `transfers.rs::create_export`，detail 含 export_type/UID/object_count |
| 审计查询 API「可写不可查」 | ✅ | `GET /admin/audit`（`routes.rs::audit_routes`），`ViewAuditLog` 鉴权，查看动作本身写 `view_audit_log` 审计；admin 默认持有（模型测试 `admin_can_do_everything` 含 ViewAuditLog，`privileged_actions_are_admin_only` 断言非 admin 不可） |

### §6.2 迁移（0027_audit_institution.sql）

| 项 | 结论 |
| --- | --- |
| `institution_id` 列 + FK | ✅ |
| 历史回填（user_fk 关联 + 补 1） | ✅ 与设计 §6.2 逐句一致 |
| NOT NULL | ✅ |
| 索引 `(institution_id, occurred_at DESC)` | ✅ 与查询形态匹配 |
| `SET DEFAULT 1`（设计之外一行） | 见裁决 ③：**必要**（否则 record() 每次写入失败），但留多机构正确性债 |

### §6.3 detail 模式

- QIDO：`{"match": "PatientName=ZHANG*,StudyDate=…", "result_count": N, "wildcard": bool}` ✅；`result_count` = 访问控制过滤后、分页前总数（口径正确，注释已说明）；路径 UID 在 audit 前已 merge 进 query，摘要完整。
- WADO：study/series/sop + count ✅。
- Export：export_type + object_count（`sources.len()` 确为**实例数**——`ExportSource` 逐 SOP 一行，与 `progress_total` 同一口径）✅。
- worklist：`result_count = rows.len()` = **页大小**（limit 截断），非总命中数（Minor-5）。

### §6.4 查询 API 权限

- `ViewAuditLog`（默认仅 admin）✅；机构硬边界 `institution_id = identity.institution_id` ✅；`institution` 参数仅作额外收窄（跨机构 → 空结果，不泄露存在性）✅；查看自身入审计 ✅（集成测试 ③ 验证落库）。

### 缺失项清单

1. ❌ **DIMSE C-FIND 的 `QueryImages` 审计**——设计 §3.1 与 §6.1 明确把 C-FIND 列为调用点，实现未接入，且**报告未披露**（不在 8 条 Concern 里，属静默省略）。
2. （部分）服务账号导出不写 `ExportImages` 审计（实现者裁决 6，与 §6.3「transfers 导出入审计」未划口）——Important-3。
3. （口径）worklist `result_count` 语义弱于 §6.3「结果条数」——Minor-5。

---

## 二、实现者 4 个偏差裁决的评审

| 裁决 | 结论 | 理由 |
| --- | --- | --- |
| ① `/admin/audit` 经 clinical.rs admin 子树 merge（main.rs 不可改） | **合理**，附一个副作用 | 路由定义在 `routes.rs::audit_routes()`（满足字面要求），clinical.rs 仅加一行 merge + audit helper 一行委托，未触碰报告端点。双中间件（外层 ManageUsers + 内层 ViewAuditLog）实际 admin-only，更严不更松。**副作用**：若未来 §5 通过 grants 给非 admin 授 `ViewAuditLog`，该端点仍被外层 ManageUsers 卡死——需在 v0.5 权限体系化时拆层；且集成测试只证明 ManageUsers 拒绝，未隔离验证 ViewAuditLog 中间件（Minor-6）。 |
| ② QIDO 审计落点在 `routes.rs::execute` | **合理** | qido.rs 是纯参数翻译层（无 pool/identity），execute 是唯一真实执行点；qido.rs 提供可单测的 `match_summary()`/`has_wildcard()`/`query_summary()`/`has_wildcard_key()`（含 2 单测）。路径约束并入后生成摘要，审计信息准确。 |
| ③ 迁移加 `SET DEFAULT 1`（record() 不写 institution_id） | **必要且合理**，留债需登记 | 已核实：`pacs_auth::audit::record` 的 INSERT 列（user_fk, username, action, outcome, patient_id, study/series/sop, client_ip, user_agent, detail）**不含 institution_id**；且 `transformations.rs`（4 处）、`clinical.rs`（1 处）直插 SQL 同样不含。设计 §6.2 原 SQL 无默认值 + SET NOT NULL 会让**每一次**审计写入违反非空约束而静默失败（record 尽力而为、只记 error 日志）——设计本身有缺陷，此裁决是修复。代价：多机构部署下新行全部落机构 1（机构 1 admin 可见全员活动、其他机构 admin 查不到本机构新行）——跨租户治理债，已在迁移注释与报告 Concern 3 标注。当前 `users.institution_id DEFAULT 1`、单机构现实不受影响。**建议协调者把「Entry 携带 institution_id + 移除 DEFAULT」登记进 v0.5 权限体系化任务。** |
| ④ 独立测试库 `pacs_test_audit` | **合理** | 共享 `pacs_test` 被并行 wave 的 0028 污染是环境事实。已核对迁移编号跨 wave 无冲突：wt-review=0026、wt-audit=0027、wt-search=0028。合并后需统一测试库策略（⚠️-5）。 |

---

## 三、问题分级

### Critical（必须修）

**无。** 无注入面、无跨机构 API 泄露、无分页缺陷、无并发破坏；`cargo check --all-targets` 实际跑通。

### Important（应修）

1. **DIMSE C-FIND 无 `QueryImages` 审计（规范缺口，静默省略）**
   - 位置：`crates/pacsd/src/store_handler.rs:176`（`FindHandler::find` 实现）、`crates/pacs-dimse/src/find.rs:96`（`handle_find`，仅有 `calling_ae_title` 可归因）。
   - 理由：设计 §3.1/§6.1 明确把 C-FIND 列为 `QueryImages` 审计接入点之一；C-FIND 是真实活跃路径（`pacsd/tests/find_interop.rs` 有 DCMTK 互操作验收），且 C-FIND 走 `pacs_db::find()`——连机构边界都没有（设备连接无用户身份，属既有设计）。实现报告未提及此点（非裁决、是遗漏）。修复需设计裁决：设备级审计（user_fk NULL + username=calling_ae_title + detail 带 AE）或明示移出范围。**若协调者裁定 C-FIND 属于本任务范围，此条升级为 Critical（三大欠账之一未闭环）。**

2. **`record()`/`Entry` 不携带机构信息 → 多机构审计归属错误（SET DEFAULT 1 的债）**
   - 位置：`crates/pacs-auth/src/audit.rs:176`、`crates/pacs-db/migrations/0027_audit_institution.sql`。
   - 理由：所有 record() 路径新行落机构 1；§6.2 加列的初衷（多机构审计隔离）在写入侧未达成。当前可接受（单机构正确、文档已标注），但**必须**在 v0.5 登记修复（Entry 携带 institution_id 或 record 增参），否则多机构上线即错。

3. **服务账号导出的 `ExportImages` 审计缺口**
   - 位置：`crates/pacs-web/src/transfers.rs:331`（`if let Some(user) = user`）。
   - 理由：`create_export` 显式接受 `ServiceIdentity`，服务账号导出完全不写 `ExportImages`。设计 §6.3 未划此口。实现者称「service_accounts 侧记录」，**无法从 diff 验证**（⚠️-2）。合规意图下导出路径必须可审计，需协调者确认服务账号侧确有留痕，或补设备/服务归因的审计行。

4. **测试断言强度不足（非空断言 + 共享库不清理 + QIDO 真实路径无集成测试）**
   - 位置：`crates/pacs-web/tests/audit_api.rs`。
   - 理由：`total >= 1`/`>= 2` 弱断言；测试间共享 DB 不清理（靠随机用户名 + 弱断言规避累积）；QIDO/WADO/Export 真实路径的审计写入**无集成测试**（QIDO 仅有 2 个纯函数单测，无 DICOM fixture）；`patients_search_writes_query_images_audit` 断言接受 `OK || BAD_REQUEST` 双状态。建议：QIDO 用 fixture 断言 detail 三字段、断言精确 total（用唯一 action 值隔离）、断言导出路径写 `export_images`。

### Minor（可延后）

5. **worklist `result_count` 口径 = 页大小**（`worklist.rs:75`）：`rows.len()` 是 limit 截断后的页大小，非总命中数（QIDO 侧口径正确）。可接受，建议 detail 注明口径或在实现侧改为查询总数。
6. **ViewAuditLog 中间件被外层 ManageUsers 遮蔽**（`clinical.rs` merge + `routes.rs:808`）：双中间件实际 admin-only；集成测试只验证 ManageUsers 拒绝。未来 §5 grants 授权失效。当前矩阵无法构造「有 ManageUsers 无 ViewAuditLog」场景，记录即可。
7. **WADO 审计记「尝试」而非「成功」**（`wado.rs:978/986/994`）：审计在 spawn_blocking 读取/解析前写入，失败路径仍记 success。合规上访问尝试可接受，建议 detail 加 `"attempted": true` 或后移审计点。
8. **count(*) 与 items 两查询非事务**（`pacs-db/src/audit.rs`）：并发写入下 total 可能轻微漂移。分页常规取舍，可接受。
9. **worklist 浏览路径（patient_studies/study_series）不审计**：属导航非搜索，设计只列「病人列表查询」，可接受；记录语义边界。

---

## 四、⚠️ 无法从 diff 验证的项（需协调者确认）

1. **C-FIND 是否属于本任务范围**：设计写了、实现没做也没披露。协调者需裁定：补做（升级 Critical）或明示移出范围并补文档。
2. **服务账号导出轨迹**：实现者称 service_accounts 侧记录，diff 内无证据，需确认该侧确有审计/日志留痕。
3. **全量测试/clippy/fmt 结果**：报告称 20 tests 全过、clippy -D warnings 零警告、fmt 干净、viewer tsc+vitest 全过。我仅独立验证了 `cargo check --all-targets`（通过、零警告）；测试跑数依赖真实 DB，未重跑。
4. **前端 Tauri 命令缺口（报告 Concern 5）**：`listAuditLog` → invoke `audit_log_get` 在 src-tauri 未接线（不在本任务文件域），打包应用审计 tab 会报错。需后续任务接线，本任务不算实现缺陷但交付物不完整。
5. **测试库合并策略**：三个 wave 各自测试库（audit=0027、review=0026、search=0028），合并后共享库迁移状态统一与 CI 的 `PACS_TEST_DATABASE_URL` 策略需协调者定。
6. **审计表膨胀归档**：设计 §11 已归 D1 指标管线，不在本任务范围；确认无需本任务处理。

---

## 五、代码质量要点（正向确认）

- **SQL 注入面**：`pacs-db/src/audit.rs` 全部参数化（$1–$10 bind）；patient/study 的 `ILIKE '%' || $7 || '%'` 通配在**值**里，不在 SQL 文本里；QIDO 路径 UID 走既有参数化 find。无拼接。
- **机构边界**：查询硬限定 `institution_id = $1`（identity.institution_id），`institution` 参数仅收窄——无跨机构读取面。
- **时间参数 DoS**：`parse_time_bound` 仅 `NaiveDate::parse_from_str`/`parse_from_rfc3339` 常数级解析，无循环无正则；非法输入 400。无 DoS 面。
- **分页正确性**：稳定排序 `ORDER BY occurred_at DESC, id DESC`；limit/offset 双层钳制（handler 与 db 层，`clamp(1,200)`/`max(0)`）；total 与 items 同 WHERE。
- **审计写入不阻断**：`routes::audit` → `record` 失败只 `tracing::error!`（沿用既有约定），QIDO/WADO/worklist/export 均在业务响应前 fire，失败不破坏业务路径。
- **错误处理**：审计查询失败 → 500 且 `tracing::error!`，不回内部细节；非法参数 400 带中文说明。
- **注释与文档**：迁移、detail 口径、裁决理由均有注释；qido 摘要辅助函数可单测。

---

## 六、质量结论

**Needs changes（待协调者裁决后放行）**

- 无 Critical 代码缺陷；SQL 安全、机构边界、分页、并发均合格；四个偏差裁决全部合理（③ 更是修复了设计自身的缺陷）。
- 阻塞项为 **Important-1（C-FIND 审计缺失）**：这是设计明确范围、实现静默省略的规范缺口，必须先裁决——补做，或明示移出范围并更新设计/报告。
- 放行条件：① 协调者裁定 C-FIND 归属并落实（补实现或改文档）；② Important-2 的 v0.5 技术债登记；③ Important-3 服务账号导出留痕确认；④ 测试增强（QIDO/Export 真实路径断言）可作为本任务收尾或后续任务补。
- 若协调者裁定 C-FIND 不在本任务范围，其余问题均为 Minor/文档债，可 Approved。
