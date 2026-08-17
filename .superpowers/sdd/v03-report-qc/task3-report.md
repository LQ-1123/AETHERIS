# Task 3 报告 — 搜索增强 v1（设计文档模块 D）

- **状态**: DONE
- **分支**: `feat/search-v1`（基于 BASE 256dd35）
- **提交**: `0283a9f` — `feat(search): 病人列表搜索增强 v1——组合筛选 + keyset 分页 + 筛选条`（12 文件，+1563/−50）

## 交付内容

1. **组合筛选**（`crates/pacs-web/src/worklist.rs` + `crates/pacs-db/src/worklist.rs`）
   - `from_date` / `to_date`：study_date 范围，接受 `YYYYMMDD` 或 `YYYY-MM-DD`，其余格式 400；起始晚于结束也 400。
   - `device_id`：`series.source_device_fk` EXISTS 子查询（UUID）。
   - `modality`：`studies.modalities @> ARRAY[$m]`（GIN 索引可走，复用 0001 索引），输入统一转大写。
   - `report_status`：`pending`（无报告或 draft）/ `submitted`（`r.status='submitted'`，严格=待审，不含 under_review）/ `signed` / `positive`（`is_positive`）。
   - 保留 patient_name / patient_id 模糊匹配（`%包含%`、转义 `%`/`_`）。
   - 筛选在 `study_filter` CTE 内先行限定检查，聚合（study/series/instance 计数 + 报告状态计数）只统计命中检查。

2. **keyset 分页**（`(MAX(study_date), patient.id)` 游标）
   - 响应从裸数组改为 `{ "patients": [...], "next_cursor": string|null }`；每个 `PatientSummary` 字段与原来完全一致。
   - 游标 = `URL_SAFE_NO_PAD(base64("<YYYY-MM-DD>|<patient_id>"))`（日期为空=null）；`cursor_id==0` 即第一页；内部取 `limit+1` 判定 `has_more`。
   - 排序 `MAX(study_date) DESC NULLS LAST, p.id`（去掉原 `p.patient_id` 冗余 tiebreak，保证与游标键一致、全序稳定）。
   - `offset` 参数不再解析（serde 忽略未知字段，旧客户端带 `offset` 的 query string 不 400，等价第一页——按任务口径）。

3. **迁移 `0028_search_indexes.sql`**
   - `studies_institution_date_idx ON studies(institution_id, study_date DESC, id)`（按设计原文）。
   - 模态索引见裁决 2。

4. **前端筛选条**（`apps/viewer/src/app.ts` + `api.ts` + `types.ts` + `styles.css`）
   - 日期范围（两个 date input）+ 设备下拉 + 模态下拉 + 报告状态下拉 + 查询/重置。
   - 筛选条件存 localStorage（键 `remote-pacs.worklist-filters`，沿用宽度持久化模式），启动恢复、选项加载时校验失效项并自动清除。
   - 翻页改为游标栈：`patientCursors[i]` 是取第 i+1 页的游标；下一页 push next_cursor，上一页 pop（keyset 无法倒退，用栈支持）。
   - 候选值来自新增端点 `GET /patients/filter-options`（设备=机构内有可见序列的设备，模态=去重升序，均按设备授权可见性过滤，非 admin 生效）。

5. **测试**
   - `crates/pacs-db/tests/worklist_search.rs`（4 个集成测试，独立机构隔离数据）：日期范围/设备/模态/报告状态各自生效 + 组合 + 姓名/PatientID 模糊匹配保留 + keyset 翻页无重复无遗漏（含 NULL 日期排最后、日期+游标组合翻页）+ 筛选候选值（admin 与可见性过滤）。
   - `crates/pacs-web/src/worklist.rs` 单测：日期双格式解析/非法 400、设备/模态/状态校验、游标 round-trip 与垃圾输入拒绝。

## 质量门禁

| 门禁 | 结果 |
| --- | --- |
| `cargo test -p pacs-web -p pacs-db` | 全绿（pacs-web lib 48 + 集成全量 + worklist_search 4） |
| `cargo clippy -p pacs-web -p pacs-db --all-targets -- -D warnings` | 零警告 |
| `cargo fmt --all -- --check` | 通过 |
| `cd apps/viewer && npm test` | 80/80 通过（16 文件） |
| `npx tsc --noEmit`（viewer） | 通过 |
| `cargo check`（apps/viewer/src-tauri，Tauri 桥） | 通过 |

测试说明：`worklist_search` 集成测试依赖 `PACS_TEST_DATABASE_URL`（未设置自动跳过，与既有测试一致）；`submitted` 状态属于并行任务 0026，测试 setup 将 `diagnostic_reports` 状态 CHECK 扩展为 5 态以模拟合并后 schema（见裁决 5）。

## 歧义裁决（设计文档为权威，最小改动、向后兼容）

1. **迁移编号**：设计 §8.2 写作「迁移 0026」，但 §9 与任务台账（progress.md）将 0026/0027 划给并行模块 A/Phase0、0028 锁定给本任务 → **采用 0028**。
2. **模态索引**：设计原文 `ON studies(institution_id, modalities_in_study)` 的列不存在（真实列是 0001 的 `modalities`），且索引名 `studies_modalities_idx` 已被 0001 的 GIN 索引占用（元素包含查询 `@>` 本就由该 GIN 服务）→ 按真实列 + 非冲突名建 `studies_institution_modalities_idx ON studies(institution_id, modalities)`。
3. **响应结构**：裸 JSON 数组无法「只加 cursor 字段」→ 包裹为 `{patients, next_cursor}`；`PatientSummary` 逐字段不变；唯一消费方为同仓库 viewer，已同步升级。旧客户端不传 cursor 得第一页。
4. **offset 兼容**：保留解析不报 400，keyset 下忽略（任务明示「不传 cursor 等价于第一页」）。
5. **submitted 状态**：0026 未合入本克隆，测试用 `DROP CONSTRAINT + ADD 5 态 CHECK` 模拟合并后 schema，保证 0028 的筛选 SQL 在真实合并后环境可验证。
6. **文件域边界**：端到端筛选必须经过 Tauri 桥，故最小增补 `apps/viewer/src-tauri/src/{commands.rs, remote.rs, main.rs}`（仅 `list_patients` 签名扩展 + 新增 `list_patient_filter_options` 命令），不改任何并行任务文件。
7. **候选值来源**：设备/模态下拉需要数据源，新增 `GET /patients/filter-options`（均落在任务允许的 worklist.rs 两个文件内）。
8. **submitted 语义**：严格取 `r.status='submitted'`（待审）；`under_review`（审核中）不并入。
9. **前端 DOM**：`index.html` 不在允许文件域内，筛选条 DOM 由 app.ts 动态构建插入；样式加在 `styles.css`（src/ 内）。

## Concerns

- **预存测试环境污染（与本改动无关）**：共享 `pacs_test` 库反复跑全量套件会累积机构 1 的未归属序列；`admin_console.rs` 的 `device_registration_approval_and_series_attribution` 假定未归属列表 <100 条（`list_series_sources` LIMIT 100 + 其序列 study_date=NULL 排最后），累积超限后该测试失败。已通过重建 `pacs_test` 库验证全绿。建议后续给该测试加数据隔离（独立机构或清理钩子）。
- 视图预设中已失效的设备/模态选择会在选项加载后被自动清空（避免选出无效值）。
- keyset 分页天然不支持直接跳到任意页（offset 语义消失）；前端用游标栈支持上一页，符合任务「客户端不传 cursor 等价于第一页」的口径。
- 前端筛选条无 app.ts 级 DOM 渲染测试（现有 vitest 全部为纯逻辑模块、node 环境、无 jsdom 基建）；后端 SQL 已全覆盖，前端以 tsc + 既有 80 测试为门禁。
- 并行任务若与 0026 合并：本任务的 `submitted` 筛选与 5 态 CHECK 在合并后自然生效，无需改动。

---

# Fix Round 1（审查后修订）· 2026-08-17

审查结论：Approved（有条件）· 0 Critical / 2 Important / 9 Minor。以下处理 2 个 Important；9 个 Minor 延后。

## I-1（必修）· 移除冗余模态索引 — 已修

`0028_search_indexes.sql` 中删除 `studies_institution_modalities_idx ON studies(institution_id, modalities)`：

- 理由（采纳审查意见）：`modalities` 是 TEXT[]，btree 数组 opclass 无 contains 策略，该索引对 `modalities @> ARRAY[...]` 查询不可用；模态筛选实际由迁移 0001 的 GIN 索引 `studies_modalities_idx` 服务。btree 冗余，仅增加写放大。
- 0028 现只保留 `studies_institution_date_idx ON studies(institution_id, study_date DESC, id)`；迁移注释说明模态筛选由 0001 GIN 服务及设计原文列名不存在的背景。
- 验证：重跑 `cargo test -p pacs-web -p pacs-db` 全绿，`worklist_search` 4 个集成测试（含模态筛选 CT/MR 断言）通过，确认走 0001 GIN 后行为不变；测试库重建 0028 后仅剩 `studies_institution_date_idx` 一个索引。

## I-2（必修）· 文档化 keyset 分页现实 — 已修

`crates/pacs-db/src/worklist.rs` 的 `list_patients` 文档注释补充（0028 迁移注释同步）：

- 游标键是聚合 `MAX(study_date)`，翻页条件只能放 HAVING，无法下推为索引条件——每页仍对该机构全量 GROUP BY + Sort，「避免深翻页 O(n)」未完全达成。
- 实际受益：筛选本身下推到 `study_filter` CTE；0028 的日期索引加速日期范围扫描。
- P2 优化方向：物化 `patients.latest_study_date`（入库时维护），使游标条件落到普通 WHERE、可走索引。
- 不改变任何行为。

## 裁决记录 · QueryImages 审计归属（reviewer 提出，合并后记入 ledger）

`/patients/filter-options` **不写** QueryImages 审计：该端点只返回下拉候选（设备/模态列表），不返回患者数据，非合规意义上的查询行为。

## 门禁复跑（fix round 1）

| 门禁 | 结果 |
| --- | --- |
| `cargo test -p pacs-web -p pacs-db` | 全绿（含 worklist_search 4） |
| `cargo clippy -p pacs-web -p pacs-db --all-targets -- -D warnings` | 零警告 |
| `cargo fmt --all -- --check` | 通过 |
| `cd apps/viewer && npm test` | 80/80 通过 |

## Fix round 1 提交

- `feat(search): 0028 移除冗余模态 btree 索引并注释 keyset 分页现实`（迁移 0028 瘦身 + list_patients/0028 注释，行为不变）
