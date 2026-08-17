# Task 1 fix round 1 定点复核 — C-FIND QueryImages 审计补链

复核者：scoped re-reviewer（会话 cf5990de-235c-4493-b5bd-8b64ecda3fb2）
日期：2026-08-17
范围：仅复核 fix round 1（commit `b58e5fd`，2 文件 +116 行），不扩大范围。
输入：`task1-fix-recheck.patch`、`task1-review.md`、设计 §6.1/§6.3、wt-audit worktree 源码。

## 复核方法（证据）

- **patch == commit**：`git show b58e5fd` 的 diff 主体与 `task1-fix-recheck.patch` 逐字节一致（仅差 git header 行）。
- **编译**：`cargo check -p pacsd --all-targets` 在 wt-audit 实际跑通（8.1s，零警告，含 `#[cfg(test)]` 测试模块）。
- **API 契约逐一对照**：`pacs-auth/src/audit.rs`（`Action::QueryImages` as_str=`"query_images"`、`Outcome`、`Entry{username,detail,..}`、`pub async fn record(pool, action, outcome, entry)`）；`pacs-web/src/qido.rs`（`pub fn query_summary(&Query)->String`、`pub fn has_wildcard_key(&Query)->bool`，`pub mod qido` 已导出）；`pacs-dimse/src/find.rs`（`FindRequest{query:&Query, sop_class_uid, calling_ae_title}`）；`pacs-core/src/query.rs`（`QueryLevel::as_str` Study→`"STUDY"`）；sqlx workspace `migrate` feature 在位。
- **口径对照**：QIDO 真实落点 `pacs-web/src/routes.rs:272-279`（detail=`{"match","result_count","wildcard"}`，`record(...).await` 在响应前 fire）。
- **未跑测试**：本机无 `PACS_TEST_DATABASE_URL`，新单测会走既有 skip 路径（CI 断言强制设置）；测试逻辑经静态核验，未实际执行。

---

## 一、原 Important-1（唯一硬缺口）是否真实 ADDRESSED：✅ ADDRESSED

| 复核点 | 结论 | 证据 |
| --- | --- | --- |
| 审计调用在 C-FIND 实际执行点 | ✅ | 落点 `store_handler.rs::PacsStoreHandler::find`（`FindHandler` impl，`pacs_dimse::handle_find` 的上游执行端）——正是原审查指定的位置。`pacs_db::find` 成功后、`Ok(FindResponse)` 前写入。 |
| 写入不阻断查询 | ✅ | `record()` 失败仅 `tracing::error!`（audit.rs 头注释的既有取舍，不返回错误）；查询结果在调用前已算完。`record().await` 在响应前内联 await 与 QIDO 落点（routes.rs:279）同模式，一致不更糟。 |
| username 归因合理 | ✅ | `username=Some(calling_ae_title)`、`user_fk=NULL`（`..Default::default()`）——正是原审查建议的「设备级审计（user_fk NULL + username=calling_ae_title）」；DIMSE 无用户身份，AE Title 白名单是设计认可的归因模型。代码注释明示此裁决依据（设计 §6.1）。 |
| detail 与 QIDO 口径一致 | ✅ | 逐字段对照 routes.rs:272-279：`match=query_summary(query)`、`result_count=identifiers.len()`、`wildcard=has_wildcard_key(query)`——同一函数、同一语义；另加 `level` 字段（查询层级本就是查询条件一部分，纯增量，detail 为自由 JSON，不破坏任何消费方）。result_count 语义=总命中数：`pacs_db::find` 超限返回 `TooManyResults` → `FindFailure::Unsupported`（不进审计），故走到审计点时 `len()` 即全量匹配数，与 QIDO「总数」口径一致。 |
| 单测 | ✅ | 真实 DB 集成测试（见下「新破坏检查·测试质量」）。 |

## 二、fix diff 是否引入新破坏：未发现

- **依赖**：`pacsd/Cargo.toml` 仅新增 `serde_json`（dependencies）；`pacs-auth`/`pacs-web` 本就是 pacsd 既有依赖（Cargo.toml L17-18），无新 crate 边、无循环。`serde_json` 同时残留在 dev-dependencies（L41）——合法但冗余，非缺陷。
- **模块可见性**：`pub mod qido`（pacs-web lib.rs:19）、`pub mod audit`（pacs-auth lib.rs:8）均导出；sqlx `migrate` feature 在位（`MigrateDatabase` 可用）。
- **编译**：`cargo check --all-targets` 零警告通过（含测试模块）。
- **测试质量（真断言、真 DB）**：走 `PACS_TEST_DATABASE_URL` 真实 PostgreSQL——建库（不存在时）、迁移、`Store::open` 真落盘、真 `handler.find()`；断言精确：恰 1 行 `action='query_images' AND username='AUDIT_TEST_SCU'`、username 精确相等、`detail["match"]` 含 `"PatientName=DOE*"`、`wildcard==true`、`result_count` 为 number、`level=="STUDY"`。隔离设计：唯一 StudyInstanceUID 收窄必不命中（不依赖测试库历史数据）+ 唯一 username 过滤（重复运行安全）+ `OnceLock<Mutex>` 串行化建库/迁移。env-var skip 模式与 pacsd 既有 `startup.rs`/`find_interop.rs`/`wado_interop.rs` 完全一致。**局限：本机未实际运行（无测试库连接串），CI 会执行。**
- **文件域冲突**：fix 仅触 `crates/pacsd/Cargo.toml` + `crates/pacsd/src/store_handler.rs`；未碰 clinical.rs / qido.rs / worklist.rs / routes.rs / audit_api.rs 等 Task 1 主域文件。并行 wave（wt-review=0026、wt-search=0028、wt-b1）diff 中零 pacsd 文件——无跨任务文件冲突。

## 三、原 findings 逐条状态

| 原 finding | 状态 | 说明 |
| --- | --- | --- |
| **Important-1** DIMSE C-FIND 无 QueryImages 审计 | **ADDRESSED** | 见上表；设计 §6.1「2/3」→ 3/3 闭环。 |
| **Important-2** record()/Entry 不带 institution_id（SET DEFAULT 1 的债） | NOT ADDRESSED（本 fix 范围外，原审查已定性为可接受的登记债） | fix 未改 audit.rs 写入侧；C-FIND 行与其他动作同样落机构 1，未新增债务。原放行条件 ②（登记 v0.5）仍待协调者动作，不阻塞本 fix。 |
| **Important-3** 服务账号导出不写 ExportImages | NOT ADDRESSED（本 fix 范围外） | 原审查放行条件 ③ 需协调者确认 service_accounts 侧留痕；与本 fix 无关。 |
| **Important-4** 测试断言强度（audit_api.rs：`>=1` 弱断言、QIDO/Export 无真实路径集成测试） | 部分 ADDRESSED（C-FIND 路径） | 本 fix 为 C-FIND 补了强断言真实 DB 测试（远超原审查对「真断言/走真实 DB」的要求）；但 audit_api.rs 中 QIDO/Export 断言未动——原审查放行条件 ④ 已明确「可作为本任务收尾或后续任务补」，不阻塞。 |
| Minor-5 ~ Minor-9 | NOT ADDRESSED（范围外，原审查均判可延后） | 不变。 |

## 四、设计 §6.1 完整性

§6.1 要求 QIDO-RS / Viewer 搜索 / C-FIND 三个调用点全部接入 `QueryImages`。补链后：QIDO-RS ✅（routes.rs::execute）、Viewer 病人列表 ✅（worklist.rs::patients）、**DIMSE C-FIND ✅（本 fix）**——三大欠账之 QueryImages 已 3/3 闭环；`RetrieveImages`/`ExportImages`/查询 API 原审查已确认 ✅，本 fix 未扰动。§6.3 detail 模式 `{"match","result_count","wildcard"}` 在 C-FIND 侧逐字段一致（+level 增量）。

## 五、结论

**✅ 放行（fix round 1 通过）。**

- 唯一硬缺口（原 Important-1）被真实、正确、合规地补上：落点正确（实际执行点）、不阻断（既有 record 取舍）、归因合理（calling AE title = 设计认可的 DIMSE 身份）、detail 与 QIDO 口径逐字段一致；配套真实 DB 集成测试断言强度足。
- fix 未引入新破坏：编译零警告、无新依赖边、无跨任务文件冲突、未触碰 Task 1 主域文件。
- 其余原 findings（Important-2/3/4 剩余项、Minor 5-9）不在本 fix 范围，原审查均已定性为非阻塞（登记债/协调确认/后续任务补）；协调者按原放行条件 ②③④ 落实登记与确认即可。
- 遗留提示：新单测需在 CI（设 `PACS_TEST_DATABASE_URL`）实际跑一次确认落库断言；本机复核仅完成编译级验证。
