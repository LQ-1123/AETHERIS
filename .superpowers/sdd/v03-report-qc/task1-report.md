# Task 1 报告 — Phase 0 审计补链（feat/audit-chain）

日期：2026-08-17
实现者：implementer（会话 34f99332-7f89-4c93-a018-3b55910c2a0e）
工作目录：`/Users/sunyulin/Documents/vscode/remote_pacs/.superpowers/sdd/v03-report-qc/wt-audit`
依据：`docs/superpowers/specs/2026-08-17-report-qc-closed-loop-design.md` §6（审计补链）与 §4.2（迁移编号）

## 状态：DONE

## 改了什么

### 1. 审计写入接入（原审计枚举零调用 → 全部接线）

| 动作 | 调用点 | detail |
| --- | --- | --- |
| `QueryImages` | QIDO-RS 三端点（`routes.rs::execute`，QIDO 实际执行处） | `{"match": "PatientName=ZHANG*,StudyDate=…", "result_count": N, "wildcard": bool}`；result_count = 访问控制后、分页前的匹配总数；wildcard = 任一匹配键为通配 |
| `QueryImages` | Viewer 病人列表（`worklist.rs::patients`，只加审计不改查询逻辑） | `{"match": 查询串, "result_count": rows.len(), "wildcard": 空查询或含 %/*/_}` |
| `RetrieveImages` | WADO-RS 三条（`wado.rs` instance/metadata/frames） | `{"study_instance_uid", "series_instance_uid", "sop_instance_uid", "count": 1 或请求帧数}` |
| `ExportImages`（**新增枚举**） | `transfers.rs::create_export`（导出任务创建时） | `{"export_type": "study"|"series", "study_instance_uid", "series_instance_uid", "object_count": 对象数}` |

- `crates/pacs-auth/src/audit.rs`：新增 `Action::ExportImages`（as_str `"export_images"`），并把新变体加入 `action_names_are_distinct` 测试数组。**未动其他变体**（并行任务加 4 个审核动作枚举不受影响）。
- `audit()` helper 从 `clinical.rs` 提取到 `routes.rs`（`pub(crate) async fn audit`，record + Entry::for_user + with_detail），clinical.rs 的私有 helper 改为一行委托；qido/worklist/wado/transfers 全部复用。写入失败不阻断业务（`record` 内 `tracing::error!`，沿用既有约定）。
- `qido.rs` 新增 `QidoRequest::match_summary()` / `has_wildcard()` 与自由函数 `query_summary()` / `has_wildcard_key()`（含 2 个单测）。

### 2. 审计查询 API（「可写不可查」修复）

- 新端点 `GET /admin/audit`，参数 `action/user/institution/from/to/patient/study/limit/offset`。
- 权限：`ViewAuditLog`（默认仅 admin）。路由定义在 `routes.rs::audit_routes()`（ViewAuditLog 中间件），一行 merge 挂进 `clinical.rs` admin 子树 → 生产路径 `/api/v1/admin/audit`。
- 查看动作本身写审计（`Action::ViewAuditLog`，detail 回显筛选条件）。
- 机构边界：强制 `institution_id = 调用方机构`（与 users/devices 等管理端点口径一致）；`institution` 筛选参数仅作额外收窄（传其他机构 → 空结果）。
- 时间语义：`from`/`to` 接受 `YYYY-MM-DD` 或 RFC3339；日期粒度 from 含当天零点、to 不含次日零点（`to=2026-08-17` 直觉上包含 17 号整天）；非法时间 → 400。
- 响应：`{"items": [...], "total": N, "limit": L, "offset": O}`；limit 默认 50、上限 200。
- `crates/pacs-db/src/audit.rs`（新文件）：`list_audit_log(pool, filter) -> AuditLogPage{items,total}`，单条 `AuditLogEntry`（id/occurred_at/username/action/outcome/patient/study/series/sop/ip/detail/institution_id）；`lib.rs` 挂出。
- 集成测试 `crates/pacs-web/tests/audit_api.rs`（4 个，走真实 DB）：① 权限拒绝（radiologist → 403）；② admin 正常查询 + action/study 筛选 + 分页 + 非法时间 400；③ 查看自身入审计（view_audit_log 落库）；④ /patients 搜索触发 QueryImages 写入。

### 3. 迁移 `0027_audit_institution.sql`

```sql
ALTER TABLE audit_log ADD COLUMN institution_id BIGINT REFERENCES institutions(id);
-- 按 user_fk 回填用户机构
UPDATE audit_log a SET institution_id = u.institution_id FROM users u
  WHERE a.user_fk = u.id AND a.institution_id IS NULL;
-- 无法关联补 1
UPDATE audit_log SET institution_id = 1 WHERE institution_id IS NULL;
ALTER TABLE audit_log ALTER COLUMN institution_id SET DEFAULT 1;   -- 见 Concerns #3
ALTER TABLE audit_log ALTER COLUMN institution_id SET NOT NULL;
CREATE INDEX audit_log_institution_idx ON audit_log(institution_id, occurred_at DESC);
```

已验证落地：列 NOT NULL DEFAULT 1、FK 存在、索引存在；不带 institution_id 的 INSERT（模拟 `record()` 路径）正常落 1。

### 4. 管理端前端

- `apps/viewer/src/api.ts`：新增 `AuditLogEntry` / `AuditLogPage` / `AuditLogFilters` 类型与 `listAuditLog(filters)`（invoke `audit_log_get`）。
- `apps/viewer/src/admin-console.ts`：新增 `AdminTab = … | 'audit'`；「审计日志」tab（筛选条：动作下拉/用户下拉/起止日期/病人号/StudyUID + 查询/重置；admin-row 风格列表：动作·用户·时间 + 结果/Study/病人/IP/详情摘要；上一页/下一页 + 总数分页）。tab 按钮由 JS 注入到 `.admin-console-tabs`（不动 index.html，避免与并行任务冲突）。

## 测试结果

| 门禁 | 结果 |
| --- | --- |
| `cargo test -p pacs-web -p pacs-db` | **全部通过**（20 个 test result ok、0 失败；含新增 audit_api 4 测试 + qido 摘要 2 单测） |
| `cargo test -p pacs-auth` | 通过（41 lib + 7 login + 1 service_accounts，需 PACS_TEST_DATABASE_URL） |
| `cargo clippy -p pacs-web -p pacs-db --all-targets -- -D warnings` | **零警告** |
| `cargo fmt --all --check` | 干净 |
| `apps/viewer`：`npx tsc --noEmit` | 通过 |
| `apps/viewer`：`npm test`（vitest） | **16 文件 80 测试全过** |

测试库：`PACS_TEST_DATABASE_URL=postgres://sunyulin:…@127.0.0.1:5433/pacs_test_audit`（新建的独立库，见 Concerns #4）。

## Commit 列表

| hash | message |
| --- | --- |
| `3755691` | feat(audit): 迁移 0027 为 audit_log 加 institution_id（回填+NOT NULL+索引）+ pacs-db 审计查询（筛选/分页/total） |
| `d44c4f8` | feat(audit): QIDO/病人搜索/WADO/导出审计写入接入 + GET /admin/audit 查询 API（ViewAuditLog 鉴权、查看自身入审计、集成测试） |
| `7783836` | feat(audit): 管理控制台新增「审计日志」tab（筛选+列表+分页） |

基线 `256dd35`，无其他文件被触碰。

## Concerns / 裁决记录（按「最小改动、不破坏现有行为、向后兼容」）

1. **路由注册位置（偏差）**：任务说"路由注册在 `routes.rs`（只追加你的行）"，但 `routes.rs` 现有路由树（dicomweb，/dicomweb 挂载点、ViewImages）不适合审计端点；生产挂载点是 `main.rs` 的 `/api/v1` nest 挂 `clinical_routes`（main.rs 不在文件域内）。裁决：`/admin/audit` 的**路由定义**放在 `routes.rs::audit_routes()`（满足字面要求），在 `clinical.rs` admin 子树上加**一行 merge** 使其生产可达（`/api/v1/admin/audit`）。clinical.rs 改动严格限定为：audit helper 委托 + 这一行 merge，未触碰报告端点逻辑。副作用：端点同时过 ManageUsers（外层 admin 树）与 ViewAuditLog（audit_routes 内层）两层中间件 —— 实际效果仍为 admin-only，与"仅 admin 默认持有"一致，更严不更松。
2. **QIDO 审计落点（偏差）**：任务写"qido.rs"，但 qido.rs 是纯参数翻译层（无 pool/identity），真实执行在 `routes.rs::execute`。审计调用放 execute()；qido.rs 提供可单测的摘要/通配辅助。
3. **迁移 `SET DEFAULT 1`（设计文档之外的一行）**：设计 §6.2 的 SQL 无默认值，但 `pacs_auth::audit::record` 的 INSERT 不写 institution_id（pacs-auth/audit.rs 仅允许加 ExportImages 变体，不得改 record），SET NOT NULL 后**每一次审计写入都会违反非空约束而静默丢失**（审计写入是尽力而为，只记 error 日志）。加 `SET DEFAULT 1` 与回填规则"无法关联补 1"一致。多机构部署下新行落机构 1 是已知妥协 → 建议随 v0.5 权限体系化把机构信息接入 `Entry`/`record` 时移除默认值。
4. **共享测试库被并行任务污染（环境发现）**：Task 3（搜索增强）已把 `0028` 应用到共享 `pacs_test` 库，而本克隆迁移集无 0026/0028 → sqlx `VersionMissing(28)` 校验失败。裁决：新建独立测试库 `pacs_test_audit`，测试通过 `PACS_TEST_DATABASE_URL` 指向它。**建议协调者让各 wave 使用各自测试库**，合并后再统一。
5. **前端 Tauri 命令缺口（需后续接线）**：审计 tab 的数据调用 `listAuditLog` → invoke `audit_log_get`，但 src-tauri（`commands.rs` / `remote.rs` / `main.rs` 注册）不在本任务文件域内，无法在此实现。打包应用里该 tab 会显示错误直到接线。建议后续在 `remote.rs` 加 `audit_log_get(&self, filters) -> Result<Value>`（GET `api/v1/admin/audit` + 查询参数），`commands.rs` 加同名 command 并在 `main.rs` invoke_handler 注册。
6. **服务账号导出不审计**：`create_export` 的调用方可能是服务账号（无用户身份），审计仅在有用户身份时写入；服务账号轨迹由 service_accounts 侧记录，不混入用户审计。
7. **审计结果条数口径**：QIDO 的 `result_count` = 访问控制过滤后、分页前的匹配总数（调用方实际看到的分页页大小可能因 limit 更小）；此口径对合规"这次查询命中了多少"更有意义。
8. **institution 筛选参数语义**：仅作调用方机构内的额外收窄；跨机构查询返回空（不报错、不泄露存在性）。

---

# Fix Round 1（审查补做：C-FIND 审计缺失）

日期：2026-08-17（审查结论：0 Critical / 4 Important / 5 Minor，唯一硬缺口为 C-FIND 审计）

## 补做内容

- **落点**：`crates/pacsd/src/store_handler.rs::PacsStoreHandler::find`（DIMSE C-FIND 实际执行点，`pacs_db::find` 调用处；pacs-dimse 是纯协议层，无 pool/sqlx 依赖，不注入）。该处持有 `&self.pool`（与 `pacs_db::find` 同一连接池，无需打通新依赖链）+ `request.calling_ae_title` + 完整 `Query` + 结果计数，审计信息最完整。
- **写入**：`Action::QueryImages`，`Entry.username = calling_ae_title`（DIMSE 侧无用户身份，AE Title 白名单归因；user_fk 留 NULL，走迁移 0027 的 DEFAULT 1）；detail 与 QIDO 口径一致：`{"match": 条件摘要, "result_count": 匹配总数, "wildcard": bool, "level": 查询层级}`（level 为 DIMSE 独有补充）。复用 `pacs_web::qido::query_summary` / `has_wildcard_key`（pacsd 本就依赖 pacs-web，无新循环依赖）。写入失败不阻断查询（record 内部只记 error）。
- **依赖**：`crates/pacsd/Cargo.toml` 主依赖新增 `serde_json`（审计 detail 构造用；原仅在 dev-dependencies）。
- **测试**：`store_handler.rs` 内 `#[cfg(test)] mod tests`（pacsd 是 binary-only crate，集成测试无法 import 私有结构，单测是标准做法）：`c_find_writes_query_images_audit_attributed_to_calling_ae` —— 直接构造 `PacsStoreHandler::new(Store, pool)` + `FindRequest`（Study Root、唯一键收窄到必不命中 + 一个通配键），断言 audit_log 落 `query_images` 行、username=`AUDIT_TEST_SCU`、detail 含 `PatientName=DOE*` 摘要 / wildcard=true / result_count / level=STUDY。复用 PACS_TEST_DATABASE_URL 可跳过模式。

## 测试结果（fix round 1）

| 门禁 | 结果 |
| --- | --- |
| `cargo test -p pacs-web -p pacs-db -p pacs-auth` | **全部通过**（24 个 test result ok、0 失败，含 audit_api 4 个） |
| `cargo test -p pacsd --bin pacsd` | 通过（7 个，含新增 C-FIND 审计测试） |
| `cargo test -p pacsd`（互操作） | 除 qido_interop 外全过：bin 7 + byte_fidelity 2 + dimse_interop 5 + find_interop 11（C-FIND 端到端走真实 pacsd 二进制，含新审计代码）+ router_dimse_interop 1 + startup 2 + wado_interop 7；**qido_interop 4 过 6 挂为环境既有问题，基线（stash 后）同样失败，与本次改动无关**（见 Concerns #9） |
| `cargo clippy -p pacs-web -p pacs-db -p pacs-auth -p pacsd --all-targets -- -D warnings` | **零警告** |
| `cargo fmt --all` | 干净 |

## Commit（fix round 1）

| hash | message |
| --- | --- |
| `b58e5fd` | feat(audit): DIMSE C-FIND 写入 QueryImages 审计（calling AE title 归因、detail 与 QIDO 口径一致）+ 覆盖测试 |

## 追加 Concerns

- **#9（环境，非本次改动）**：`qido_interop` 的 6 个 curl 型 HTTP 测试在 baseline（`git stash` 后）同样失败 —— QIDO 响应 200 + dicom+json 头但 body 为空。本机 curl 8.7.1 (SecureTransport)。`wado_interop` 同样走 curl 却通过，怀疑与该组测试的请求形态（query 参数 + includefield）或 TLS/ALPN 行为有关，超出本任务范围，建议作为独立环境问题排查。
- **#10**：测试库累积导致 `admin_console` 的 series-sources 断言（list 上限 50、新序列 study_date NULL 排最后）在多次运行后失效 —— 非本任务引入，验证时重置测试库（DROP/CREATE pacs_test_audit）后全绿。既有测试脆弱性，建议后续改为按测试清理数据。
