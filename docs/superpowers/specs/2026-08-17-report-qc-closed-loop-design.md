# v0.3 报告质控闭环（审核流程 + 审计补链 + 权限可配置 + 工作量统计 + 搜索增强）· 设计文档

日期：2026-08-17
状态：待用户评审
需求依据：5 视角头脑风暴收敛（产品/临床/架构/合规/管理运营）+ 用户拍板决策
范围：`crates/pacs-auth` + `crates/pacs-db` + `crates/pacs-web` + `apps/viewer`

## 1. 背景与目标

v0.2.0 已交付报告工作台闭环（报告按检查一份、草稿/签发/修订、结构化报告、状态徽标、
RBAC：仅 radiologist 可写）。当前报告链路仍是**自写自审**：`sign_report` 直签，
校验 `author = 本人`（`crates/pacs-web/src/clinical.rs`），无任何审核环节。

5 视角头脑风暴（2026-08-17，5 个 subagent：产品优先级 / 临床工作流 / 架构技术 /
合规安全 / 管理运营）收敛出 v0.3 主线：**报告质控闭环**——在既有报告闭环上补
「书写-审核分离」，同时偿还全部视角共同指出的**审计欠账**（`QueryImages` /
`RetrieveImages` / `DeleteImages` 审计枚举零调用、审计日志可写不可查、
`audit_log` 无 `institution_id` 列），并带出权限可配置、工作量统计与搜索增强。

对外叙事口径变更（用户拍板决策 3 联动，v0.3 不实施 AI、仅记录口径）：
「本地 AI 数据不出院」→「**影像数据不出院、AI 辅助去标识化调用**」。
README 与演示文案的修订随 v0.4 AI 设计一并处理（`doc/` 下文档后续整体重写，不在本轮）。

## 2. 已确认决策（用户拍板）

| 决策点 | 选择 | 落点 |
| --- | --- | --- |
| 审核角色方案 | 医生互审（peer review）；谁能写报告 / 谁能审核 / 两者都有，**由 admin 配置** | 新增 `ReviewReport` 权限位 + 用户级权限授予表（见 §5） |
| 审核策略 | 医生互审，审核人≠作者硬校验 | 状态机 + `report_review_events` 全链路留痕（见 §4） |
| AI 推理选型 | 接入外部 LLM API，请求体去标识（不传姓名） | v0.4 实施；本轮只记录口径变更与合规约束（见 §8） |
| 审核启用方式 | **机构级开关**（设计决策，请评审）：`institutions.review_required`，关闭时保留现有直签流程，单医生/演示环境不卡死 | 见 §4.1 |

## 3. 范围

### 3.1 本轮做

- **Phase 0 · 审计补链**（先行，独立可交付）：
  - `QueryImages` 审计接入 QIDO-RS / Viewer 病人列表查询 / DIMSE C-FIND
  - `RetrieveImages` 审计接入 WADO-RS；新增 `ExportImages` 动作接入 transfers 导出
  - 审计查询 API（`ViewAuditLog` 权限落地——权限存在但全库无读取路由）
  - `audit_log` 加 `institution_id` 列（历史行回填）
- **模块 A · 报告审核状态机**：`draft → submitted → under_review → signed | draft`，
  `submit` / `review` 两个新端点，approve 复用现有版本快照逻辑
- **模块 B · 权限可配置**：`ReviewReport` 权限位 + 用户级授予表，admin 控制台配置
- **模块 C · 工作量统计**：从业务表聚合（书写/签发/审核/退回率/平均耗时）
- **模块 D · 搜索增强 v1**：病人列表组合筛选（时间/设备/模态/报告状态）+ keyset 分页

### 3.2 本轮不做（后置锚点）

- 三级审核（主治/主任级联）、危急值独立推送通道、审核 SLA 报表
- 审核规则细化（按检查类型/阳性标记抽审比例）——v0.3 为全量审核 + 人工提交
- AI 报告辅助（v0.4）、机构管理完整 CRUD（v0.5）、审计三权分立（v0.5）

## 4. 模块 A · 报告审核状态机

### 4.1 状态与开关

现有 CHECK：`status IN ('draft','signed','amending')`（迁移 0019）。

扩展为：`('draft','submitted','under_review','signed','amending')`。

流转（`institutions.review_required = true` 时生效）：

```text
draft ──submit──> submitted ──start_review──> under_review ──approve──> signed
                      ▲                             │
                      │                             ├─reject──> draft（附退回意见）
                      │                             │
                      └────── 修订后重新提交 ◀───────┘
signed ──amend──> amending ──修订保存──> submitted（重新走审核；开关关闭时 → signed 直签）
```

- 开关关闭：现有 `draft → signed` 直签流程原样保留（向后兼容，单医生环境可用）。
- `review_required` 默认 `false`（迁移后现有部署不受影响）。

### 4.2 迁移 `0026_report_review_workflow.sql`

```sql
ALTER TABLE institutions
    ADD COLUMN review_required BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE diagnostic_reports
    ADD COLUMN submitted_at TIMESTAMPTZ,
    ADD COLUMN reviewer_fk   BIGINT REFERENCES users(id),
    ADD COLUMN reviewed_at   TIMESTAMPTZ,
    ADD COLUMN review_comment TEXT,
    DROP CONSTRAINT diagnostic_reports_status_known,
    ADD CONSTRAINT diagnostic_reports_status_known
        CHECK (status IN ('draft', 'submitted', 'under_review', 'signed', 'amending'));

ALTER TABLE diagnostic_report_versions
    ADD COLUMN reviewed_by BIGINT REFERENCES users(id),
    ADD COLUMN reviewed_at TIMESTAMPTZ;

CREATE TABLE report_review_events (
    id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    report_fk   UUID NOT NULL REFERENCES diagnostic_reports(id) ON DELETE CASCADE,
    actor_fk    BIGINT NOT NULL REFERENCES users(id),
    action      TEXT NOT NULL,
    comment     TEXT,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT report_review_events_action_known
        CHECK (action IN ('submitted', 'review_started', 'approved', 'rejected'))
);

CREATE INDEX report_review_events_report_idx ON report_review_events(report_fk, created_at);
```

设计要点：

- `report_review_events` 是**审核全链路留痕**（谁提交/谁开始审/谁通过/谁退回、何时、意见），
  满足合规「审核记录必须可追溯」；不依赖版本快照（reject 不产生版本）。
- 版本快照 `reviewed_by/reviewed_at`：approve 时在事务内与现有版本快照一起写入，
  保持「签发即不可变」语义。`signed_by` 语义不变（执行签发动作的医师）。
- reject 时报告回 `draft`，`review_comment` 存最近一次退回意见，作者修订后重新提交；
  拒绝事件不产生版本，不污染版本历史。

### 4.3 API 扩展（`crates/pacs-web/src/clinical.rs`）

| 端点 | 动作 | 权限 | 校验 |
| --- | --- | --- | --- |
| `POST /reports/{id}/submit` | draft → submitted | WriteReport | author 本人 |
| `POST /reports/{id}/review` | body: `{action: approve\|reject, comment?}` | ReviewReport | 审核人≠作者（硬校验）；仅 under_review 可操作；approve 时正文非空校验沿用现有 sign 逻辑 |
| `POST /reports/{id}/review/start` | submitted → under_review | ReviewReport | 审核人≠作者；加锁防两人同时审 |

- 现有 `sign_report` 保留：开关关闭时直签；开关开启时对 submitted 报告拒绝（错误码 `review_required`）。
- 审计动作新增 `ReportSubmitted` / `ReportReviewStarted` / `ReportApproved` / `ReportRejected`
  （沿用枚举模式，`crates/pacs-auth/src/audit.rs`）。
- `amend` 流程：开关开启时，修订完成后进入 `submitted` 而非直接 `signed`。

### 4.4 前端（`apps/viewer`）

- 报告工作台状态徽标新增：待审核（橙）/ 审核中（紫），复用现有徽标体系。
- 作者视图：submitted 后「提交审核」按钮禁用 + 等待文案；被退回时展示 `review_comment` + 「修订后重新提交」。
- 审核人视图（有 ReviewReport 权限的 radiologist 登录）：工作台显示「待审」队列（复用 worklist），
  approve / reject 两个动作 + 意见输入框；显示报告作者，作者=本人时动作禁用（前端提示 + 后端硬校验双保险）。

## 5. 模块 B · 权限可配置

### 5.1 现状

`Role` 固定枚举 + `Permission` 枚举 + `Role::can` 集中矩阵（`crates/pacs-auth/src/model.rs`）。
代码注释明确「刻意不用权限位任意组合」——固定矩阵的审计友好性保留，**新增一层只增不减的用户级覆盖**。

### 5.2 设计

- `Permission` 新增 `ReviewReport`（as_str: `review_report`）。
- 默认矩阵：`Radiologist` 增加 `ReviewReport`？——不。默认**不**给任何角色，由 admin 显式授予，
  与「谁能审由 admin 配置」一致。admin 的 `Role::Admin => true` 不变。
- 新表 `user_permission_grants`（迁移 `0026` 内）：

```sql
CREATE TABLE user_permission_grants (
    user_fk      BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    permission   TEXT NOT NULL,
    granted_by   BIGINT NOT NULL REFERENCES users(id),
    granted_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_fk, permission),
    CONSTRAINT user_permission_grants_permission_known
        CHECK (permission IN ('review_report'))
);
```

- 生效规则：`effective(user, p) = role.can(p) OR EXISTS(grant)`。仅正向授予，不引入
  「撤销角色自带权限」的负向逻辑（避免越权面扩大，保持矩阵可审计）。
- 校验点：`review` / `review/start` 端点（`Extension<Identity>` 之后查 grants）。
- 管理端（admin-console.ts）：用户详情页加「审核权限」开关，`granted_by` 记当前 admin，
  授予动作进审计（复用 `UserModified` 或新增 `PermissionGrantChanged`——选后者，动作语义更清晰）。

### 5.3 边界

- 谁能写报告仍由角色决定（radiologist），admin 配置只影响**额外授予审核权**；
  「谁能写」如需收紧（如某 radiologist 只读），属负向覆盖，v0.3 不做，v0.5 权限体系化时评估。

## 6. Phase 0 · 审计补链

### 6.1 现状（合规/管理双视角独立确认的欠账）

| 动作 | 枚举 | 调用点 | 结论 |
| --- | --- | --- | --- |
| `QueryImages` | ✅（audit.rs） | 无 | QIDO-RS（qido.rs）、Viewer 搜索（worklist.rs）、C-FIND 均不审计 |
| `RetrieveImages` | ✅ | 无 | WADO-RS 只更新 `last_accessed_at`，不进 audit_log |
| 导出 | ❌ 无 Export 动作 | transfers.rs 注释自称 auditable 但零调用 | 需新增 `ExportImages` |
| 查看审计 | `ViewAuditLog` 权限 ✅ | 无查询 API | 只能写、不能查 |

### 6.2 迁移 `0026` 内（或独立 `0027_audit_institution.sql`）

```sql
ALTER TABLE audit_log
    ADD COLUMN institution_id BIGINT REFERENCES institutions(id);

-- 历史行回填：按 user_fk 关联用户机构；无法关联的补 institution 1
UPDATE audit_log a
SET institution_id = u.institution_id
FROM users u
WHERE a.user_fk = u.id AND a.institution_id IS NULL;

UPDATE audit_log SET institution_id = 1 WHERE institution_id IS NULL;

ALTER TABLE audit_log ALTER COLUMN institution_id SET NOT NULL;

CREATE INDEX audit_log_institution_idx ON audit_log(institution_id, occurred_at DESC);
```

### 6.3 审计写入

- QIDO-RS / Viewer 搜索 / C-FIND：`Action::QueryImages`，detail 含条件摘要 + 结果条数
  + 通配查询标记（`{"match": "...", "result_count": N, "wildcard": true}`）。
- WADO-RS：`Action::RetrieveImages`，detail 含 study/series 计数。
- transfers 导出：新增 `Action::ExportImages`，detail 含导出类型/对象计数。
- 沿用现有约定：写入失败不阻断业务、但 `tracing::error!` 显式记录（audit.rs 头注释）。

### 6.4 审计查询 API

- `GET /admin/audit?action=&user=&institution=&from=&to=&patient=&study=&limit=&offset=`
- 权限：`ViewAuditLog`（默认仅 admin；与 §5 一致，不授予第三方）。
- 响应：分页列表（id/occurred_at/username/action/outcome/对象 UID/ip/detail），
  查看动作本身写审计（`Action::ViewAuditLog`）。
- 管理端：admin-console 新增「审计日志」tab（列表 + 筛选 + 分页）。

## 7. 模块 C · 工作量统计

### 7.1 数据源（全部来自业务表，不扫审计表——管理运营视角建议）

| 指标 | 来源 |
| --- | --- |
| 书写数 | `diagnostic_reports.author_fk` 按 created_at 聚合 |
| 签发数 | `diagnostic_report_versions.signed_by/signed_at` |
| 审核数 | `report_review_events.action='approved'` 按 actor_fk 聚合 |
| 退回率 | rejected / (approved+rejected) |
| 平均书写耗时 | `diagnostic_work_items.claimed_at` → 对应报告 signed_at（版本表） |

### 7.2 API

- `GET /admin/workload?from=&to=&group_by=doctor|institution|day&user_id=&institution_id=`
- 权限：`ManageUsers`（admin）。绩效数据属个人信息：v0.3 仅 admin 可见；
  「本人看自己 + 科主任看本科区」的细分授权随 v0.5 权限体系化（合规视角建议，本轮记录不实施）。
- 返回：`[{group, written, signed, reviewed, rejected, reject_rate, avg_hours}]`。
- 管理端：admin-console 新增「工作量」tab（时间范围 + 分组选择，表格展示）。

## 8. 模块 D · 搜索增强 v1（并行支线）

### 8.1 现状（架构视角勘察）

- Viewer 病人列表 `/patients`：姓名/PatientID `%包含%` LIKE + GROUP BY 聚合查询，offset 分页。
- QIDO-RS：内存分页，10k 上限。
- 已有索引：`series(source_device_fk, study_fk)`、study_date 索引（0001）。

### 8.2 设计

- `/patients` 查询扩展组合筛选（全部可选）：
  - `from_date` / `to_date`（study_date 范围，DICOM 日期格式 YYYYMMDD 或 YYYY-MM-DD）
  - `device_id`（经 `series.source_device_fk` join / EXISTS）
  - `modality`（`studies.modalities_in_study`）
  - `report_status`：`pending`（无报告或 draft）/ `submitted`（待审）/ `signed`（已签发）/
    `positive`（is_positive）
  - `patient_name` / `patient_id`（保留现有模糊匹配）
- 分页：offset → **keyset 分页**（`(study_date, id)` 游标），避免深翻页 O(n)。
- 索引（迁移 `0026`）：

```sql
CREATE INDEX studies_institution_date_idx
    ON studies(institution_id, study_date DESC, id);
CREATE INDEX studies_modalities_idx
    ON studies(institution_id, modalities_in_study);
```

- 设备筛选优先走 `series.source_device_fk` join；若实测不达标再引入架构视角建议的
  `studies.device_ids` 摊平列（设计留作 P2 优化项，不预建冗余列）。
- QIDO-RS 端：本轮只补 `QueryImages` 审计，查询参数增强（时间/设备）随 v1 不扩展——
  DICOM 侧 C-FIND 已支持日期范围，QIDO 参数增强归入 v1 验收后按需补。
- 中文姓名模糊匹配：`pg_trgm` GIN 索引列为 P2（架构视角建议，几十万级当前 LIKE 可用）。

### 8.3 前端

- 病人列表顶部筛选条：日期范围 + 设备下拉 + 模态下拉 + 报告状态下拉 + 查询/重置。
- 筛选条件可存为视图预设（localStorage，与既有宽度持久化同模式）。

## 9. 迁移清单汇总

| 迁移 | 内容 |
| --- | --- |
| `0026_report_review_workflow.sql` | institutions.review_required；diagnostic_reports 审核列 + 5 态 CHECK；版本表 reviewed_by/at；report_review_events；user_permission_grants；搜索索引 |
| `0027_audit_institution.sql` | audit_log.institution_id + 回填 + 索引 |

## 10. 测试计划

- **权限矩阵一致性**（沿用 0002 迁移 CHECK 对照测试模式）：新权限 `review_report`
  在迁移与 `Permission::as_str` 两侧一致；`user_permission_grants` CHECK 白名单一致。
- **状态机**：submit/start_review/approve/reject 全流转单测；审核人=作者被拒；
  无 ReviewReport 权限被拒；开关关闭时直签兼容；approve 快照含 reviewed_by。
- **审计**：QIDO/搜索/导出触发对应动作；查询 API 权限校验；`ViewAuditLog` 查看自身入审计。
- **工作量聚合**：构造多医生多报告数据，断言分组/退回率/耗时口径。
- **搜索**：组合筛选 SQL 单测（日期范围/设备/模态/报告状态/keyset 游标翻页）。
- **前端**：徽标新状态渲染、审核人队列交互、管理端审计/工作量 tab（沿用现有 vitest 模式）。

## 11. 风险与开放问题

| 风险/问题 | 缓解 |
| --- | --- |
| 审核启用后工作流变长，单医生环境卡死 | 机构级开关默认关，兼容直签（§4.1） |
| 审核人无人认领（临床视角：无激励的审核必烂尾） | 工作量统计随审核一起交付（模块 C），审核量计入绩效 |
| 状态机扩展破坏现有客户端（older viewer） | 状态只增不改；旧客户端遇 submitted 状态按「待书写」附近语义展示；README 标注 |
| reject 意见与版本历史的关系 | 事件表独立留痕，不污染版本快照（§4.2） |
| 审计表膨胀（查询审计接入后量级上升） | 沿用现有索引；归档策略归 D1 指标管线（待办项，不在本轮） |
| 审核开关粒度（机构级 vs 用户级） | 机构级先行（简单、可审计）；用户级规则 v0.5 |

## 12. 实施顺序建议

1. Phase 0 审计补链（独立，先行）
2. 模块 B 权限可配置（ReviewReport + grants，先于 A 的校验落地）
3. 模块 A 审核状态机 + 前端（主线）
4. 模块 C 工作量统计（依赖 A 的审核数据）
5. 模块 D 搜索增强（并行低风险）
6. B1 跨序列同步接线收尾 + D2 备份恢复巡检（既有待办，穿插）
