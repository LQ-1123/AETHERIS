# Task 3 代码审查 — 搜索增强 v1（设计文档模块 D）

- **审查者**: task reviewer
- **审查对象**: 提交 `0283a9f`（12 文件，+1563/−50）diff 文件 `task3-review.patch`，基线 `256dd35`
- **审查标准**: 规范符合性（设计 §8.2/§8.3/§9）+ 代码质量（SQL/keyset/安全/性能）
- **日期**: 2026-08-17
- **结论**: **Approved（有条件）** — 合并前处理 Important-1（冗余模态索引）；其余为建议项

---

## 1. 规范符合性（设计 §8.2）

| 设计项 | 要求 | 实现 | 判定 |
| --- | --- | --- | --- |
| from_date/to_date | study_date 范围，YYYYMMDD 或 YYYY-MM-DD | `optional_date` 双格式解析 + 其余 400 + from>to 400；SQL `$7/$8::date` 范围 | ✅ |
| device_id | 经 series.source_device_fk | CTE 内 `EXISTS(series WHERE study_fk=st.id AND source_device_fk=$9)` | ✅ |
| modality | studies.modalities_in_study | 真实列 `studies.modalities @> ARRAY[$10]`（0001 列名，见裁决 2），输入统一大写 | ✅ |
| report_status | pending/submitted/signed/positive | 常量 + web 白名单校验 + SQL 四分支；submitted 严格=`status='submitted'`（不含 under_review） | ✅ |
| patient_name/patient_id 模糊匹配 | 保留 | `%包含%` + `ESCAPE '\'` 转义 `\`/`%`/`_`（`contains_pattern` 原样保留） | ✅ |
| keyset 分页 | (study_date, id) 游标、next_cursor、无 cursor=第一页 | `(MAX(study_date), p.id)` 游标（聚合列表的必要适配）、`next_cursor`、`cursor_id==0` 第一页；响应包裹 `{patients, next_cursor}` | ✅ |
| 迁移 0028 索引 | date 索引 + modality 索引 | date 索引按设计原文 ✅；modality 索引按真实列/非冲突名建 **但索引类型不可用（见 Important-1）** | ⚠️ |
| 前端筛选条 | 日期/设备/模态/状态下拉 + 查询/重置 | 动态构建（index.html 不在文件域，裁决 9）+ 重置 | ✅ |
| localStorage 视图预设 | 与宽度持久化同模式 | `remote-pacs.worklist-filters`，启动恢复 + 选项加载后校验失效项自动清除 | ✅ |
| 设备授权可见性（非 admin） | filter-options 与 patients 均过滤 | 两处均保留 `d.status='active' AND se.source_status='trusted' AND EXISTS(grant)`；admin 直通 | ✅ |
| 机构边界 | institution_id 保留 | CTE `st.institution_id=$1` + 外层 `p.institution_id=$1` | ✅ |
| SQL 参数化 | 无注入 | 全部 `$n` 绑定，无字符串拼接 | ✅ |

**范围核对**: 全部设计项已按 §8.2/§8.3 落地，无功能缺口。QIDO-RS 查询增强按 §8.2 原文不纳入本任务；`QueryImages` 审计属 Phase 0 并行任务职责，本 diff 不含审计调用，`/patients` 与新增 `/patients/filter-options` 的审计归属需与 Phase 0 任务对齐（见 ⚠️-5）。

---

## 2. 实现者 9 个裁决的合理性

| 裁决 | 结论 | 评述 |
| --- | --- | --- |
| 1 迁移编号 0028 | ✅ 合理 | §9 迁移清单明确 0026/0027 归并行模块 A/Phase0；§8.2 正文的「0026」为笔误，以 §9 为准。 |
| 2 模态索引按真实列 modalities + 非冲突名 | ✅ 事实正确 | 已核对迁移 0001：`studies.modalities TEXT[]` + GIN 索引名 `studies_modalities_idx` 确已占用；设计原文的 `modalities_in_study` 列不存在。**但见 Important-1：所建 btree 索引本身对 `@>` 不可用。** |
| 3 响应包裹 {patients, next_cursor} | ✅ 必要 | 裸数组无法附加游标字段；唯一消费方为同仓库 viewer 已同步升级；`PatientSummary` 逐字段不变。注意对旧客户端是硬性破坏（数组→对象），靠「viewer+server 同仓同发」消解，见 Minor-4。 |
| 4 offset 忽略不 400 | ✅ 合理 | serde 忽略未知字段（无 deny_unknown_fields），旧客户端带 offset 等价第一页，与任务口径一致。 |
| 5 测试模拟 5 态 CHECK | ✅ 合理 | 0026 未合入本克隆，`DROP CONSTRAINT + ADD 5 态` 模拟合并后 schema 才能真实验证 `submitted` 分支；合并后幂等（同名约束 DROP IF EXISTS + 同内容重加）。副作用见 Minor-5。 |
| 6 Tauri 桥最小增补 | ✅ 不越界 | 端到端筛选必须经 Tauri 会话通道，仅扩展 `list_patients` 签名 + 新增 `list_patient_filter_options` 命令 + invoke 注册，无任何无关改动；不增补则前端功能为死代码。属必要的文件域边界例外，管控得当。 |
| 7 新增 /patients/filter-options | ✅ 合理 | 候选值需数据源；代码落在允许的 worklist.rs 两文件；**已核实路由位于带 `ViewImages` 权限中间件的 router 内，新端点自动受鉴权保护**，非 admin 按设备授权过滤（与 patients 可见性语义一致）。 |
| 8 submitted 严格语义 | ✅ 符合设计 | 设计原文即「submitted（待审）」，不含 under_review；与 §4 状态机（submitted→under_review）对齐。 |
| 9 前端 DOM 动态构建 | ✅ 合理 | index.html 不在文件域；app.ts 动态插入筛选条 + styles.css 样式，均为域内文件；构建顺序（build → listeners → login 后加载 options）正确。 |

---

## 3. 问题分级

### Critical（0）

未发现正确性/安全缺陷。keyset 数学全序、机构边界、设备可见性、SQL 注入面均验证无问题。

### Important（2，均为合并前建议处理）

1. **`studies_institution_modalities_idx` btree 索引对 `@>` 不可用（冗余 + 写放大）**
   - 位置: `crates/pacs-db/migrations/0028_search_indexes.sql`（第 17-18 行）
   - 理由: btree 数组 opclass 只支持 `=,<,<=,>,>=`（元素序比较），`@>`（array_contains）无 btree 策略、仅 GIN 支持；`st.modalities @> ARRAY[$10]` 无法走该 btree。模态筛选实际由 0001 的 GIN `studies_modalities_idx` 服务（实现注释亦自认）。该索引对模态筛选无查询收益，仅增加每次 studies 写入的 btree 数组比较成本，且模态下拉的 `SELECT DISTINCT unnest(...)` 也用不上它。
   - 建议: 合并前**删除**该索引（GIN 已覆盖），或如确需机构前缀加速则改 GIN（如 `USING GIN (modalities)` 已是 0001 现状，无必要）；至少补充 EXPLAIN 证据或明确保留理由。

2. **keyset 聚合游标未真正消除深翻页 O(n)（设计目标未达成，正确性无碍）**
   - 位置: `crates/pacs-db/src/worklist.rs` — `GROUP BY p.id ... HAVING $13=0 OR ... ORDER BY MAX(st.study_date) DESC NULLS LAST, p.id LIMIT $14`
   - 理由: 游标键是聚合 `MAX(study_date)`，HAVING 无法下推到扫描/索引；Postgres 每页仍需对该机构全部命中检查做 HashAggregate + 全量 Sort 后再切片。逐页代价 O(N log N)，与 offset 翻页同阶——设计 §8.2「避免深翻页 O(n)」的目标未实际达成。真实收益是：排序语义稳定（无翻页漂移）+ 免 offset 跳过。**筛选下推本身有效**（CTE 内先行限定检查再聚合，日期/设备/模态/状态都在聚合前收缩输入集）。
   - 建议: 接受现状并在代码注释/报告里如实说明；若要真 O(k) 深翻页，需物化每病人最新日期列 + 索引（P2 项）。

### Minor（9）

1. **`positive` 筛选匹配任意状态的阳性报告** — `crates/pacs-db/src/worklist.rs` SQL `($11='positive' AND r.is_positive)`：draft/amending 的阳性报告也会落入「阳性」。设计原文即「positive（is_positive）」，实现符合字面，但临床语义上阳性通常指已签发；若意图如此建议在文档注明。
2. **`amending` 状态在报告状态筛选下不可见** — pending 严格「无报告或 draft」，signed 严格 signed；修订中的检查（amending）在任何状态筛选下都不命中（仅 positive 例外）。符合设计字面，但与基查询把 amending 计入「书写中」统计的口径不一致，确认是有意为之。
3. **from>to 400 检查无单测** — `crates/pacs-web/src/worklist.rs` handler 内 `matches!((from,to),(Some,Some) if from>to)` 逻辑正确，但单测 `date_range_parses_both_orders_without_error` 只测了解析不测 handler 级拒绝。
4. **响应形状是硬性破坏性变更** — 旧客户端（非本仓库 viewer）收到 `{patients,next_cursor}` 对象而非数组会解析失败；裁决 3 已声明「唯一消费方同仓升级」，可接受，建议在 api-reference/README 标注。
5. **`ensure_five_state_check` 修改共享测试库 schema** — `crates/pacs-db/tests/worklist_search.rs`：对共享 `pacs_test` 库执行 DROP+ADD 约束，且完成后**不还原**（库永久停在 5 态）；与同二进制并行测试存在 DDL 锁竞争窗口（当前仅 1 个测试调用，风险低但脆弱）。建议改为「若约束非 5 态才替换」的幂等守卫 + 测试后还原，或依赖合并后真实 0026。
6. **非 admin 的 device_id 筛选不要求设备授权** — CTE 的 device EXISTS 无条件检查 grant；用户拿未授权设备 UUID 筛选时不报错、结果仍受外层可见性过滤（无数据泄露），但筛选语义可能「不起作用」且存在极弱的存在性探测面。作为纯筛选可接受，建议注释说明。
7. **游标键可变** — `MAX(study_date)` 随新检查入库变化，翻页期间并发写入可能造成病人在页面间移动/重复/遗漏（keyset on mutable aggregate 固有属性，offset 同样存在漂移）。建议文档化。
8. **分页边界测试缺口** — 测试覆盖了日期区内翻页与 NULL 日期尾部，但「一页恰好跨在 有日期/NULL 边界」的组合（游标=(Some(最老日期), id) 下一页进入 NULL 区）未显式断言；已按 SQL 推演正确（`MAX IS NULL` 分支），属覆盖建议。
9. **db 层游标契约** — `(Some(date), 0)` 会被 `$13=0` 短路成第一页（web 层已杜绝该组合，测试均用 `(None,0)` 首页）；契约「cursor_id==0 即第一页」应写入文档注释防误用。

---

## 4. ⚠️ 无法从 diff 验证项

1. **Tauri 运行时参数映射** — JS `{fromDate, deviceId, ...}` → Rust `from_date/device_id` 依赖 Tauri v2 默认 camelCase→snake_case 转换，属文档化约定且 tsc/cargo check 通过，但 diff 本身无法证明运行时映射成功（编译不校验参数名）。
2. **执行计划** — 无 EXPLAIN 证据证明 GIN（`@>`）与 `studies_institution_date_idx`（日期范围）被规划器实际选用；报告「GIN 索引可走」为合理推断。
3. **门禁结果不可复验** — cargo test/clippy/fmt、npm test 80/80、tsc 均未在本审查复跑；DB 集成测试在无 `PACS_TEST_DATABASE_URL` 时自动跳过（报告已声明）。
4. **前端筛选条无 DOM 级测试** — 报告自认无 jsdom 基建，筛选条交互以 tsc + 既有 80 测试为门禁；localStorage 预设恢复/失效清理逻辑无自动化覆盖。
5. **审计归属** — 设计 §6.3 要求 Viewer 搜索接入 `QueryImages` 审计，本任务（模块 D）未加；`/patients` 与新增 `/patients/filter-options` 的审计写入属 Phase 0 并行任务职责，需协调确认不遗漏。

---

## 5. 质量结论

**Approved（有条件）** — 0 Critical / 2 Important / 9 Minor。

- 正确性与安全性过硬：keyset 游标编码/解码与 ORDER BY 全序一致（NULLS LAST + 空日期编码、`p.id` tiebreak、limit+1 has_more），垃圾游标/非法参数/越界日期均 400；机构边界双层保留；非 admin 可见性两查询一致，无跨机构/越权泄露面；SQL 全参数化，LIKE 通配符转义完整。
- 规范符合性完整：§8.2 全部筛选项、keyset、迁移、前端筛选条 + 视图预设逐项落地；9 个裁决全部合理（裁决 2 的索引类型问题是唯一实质瑕疵）。
- **合并前建议**：(a) 删除/改造 `studies_institution_modalities_idx` btree（Important-1）；(b) 在代码注释中如实说明 keyset 聚合游标的性能现实（Important-2）；其余 Minor 为文档与测试增强建议，不阻塞。
