# 评估：管理控制台「设备」与 DICOM Router「目的地」为何不统一

**日期**：2026-08-20
**评估对象**：dicom_devices（管理台设备） vs dicom_route_destinations（Router 目的地） vs dicom_observed_peers（Router 对端） vs retrieval source（拉取源）
**结论先行**：三套「对端」对象各自承担**真实的业务角色差异**，分开本身是合理业务逻辑；但「设备」与「路由目的地」两个**可配置对象之间零关联、重复录入、互不感知**是**设计缺陷**——且项目已经用同一个模式统一了拉取源（0032 迁移），却未统一路由目的地，属于**不一致的历史演进**。

---

## 1. 现状盘点：四个对象分别是什么

| 对象 | 表（迁移） | 本质角色 | 关键字段 | 管理入口 |
| --- | --- | --- | --- | --- |
| **管理台设备** | `dicom_devices` (0019) | **入站身份 + 授权主体** | calling_ae_title, source_ip, status(pending/active/disabled), approved_by/at | 管理台「设备」tab |
| **Router 目的地** | `dicom_route_destinations` (0012) | **出站发送目标** | protocol(dimse/stow), host/port, called/calling AE, use_tls, stow_url, auth_token | Router 面板（独立窗口） |
| **Router 对端** | `dicom_observed_peers` (0013) | **观测记录**（谁连过我） | calling_ae_title, remote_host, association_count | Router 面板「对端」列表 |
| **拉取源** | `dicom_devices` 扩展列 (0032) | **出站拉取来源** | is_retrieval_source, retrieval_port, retrieval_use_tls | 管理台「检索/拉取」tab |

### 1.1 四个对象的引用关系（实际代码）

```mermaid
graph TD
  A[dicom_devices<br/>入站身份+授权] -->|source_device_fk| S[series 来源归属]
  A -->|user_device_grants| U[用户设备授权]
  A -->|service_account_device_grants| SA[服务账号设备授权]
  A -.扩展列.-> R[retrieval source 拉取源]
  B[dicom_route_destinations<br/>出站目标] ---|无外键关联| A
  C[dicom_observed_peers<br/>观测] ---|无外键关联| A
  C -.观测建议.-> B
```

- `series.source_device_fk → dicom_devices`（0019）——**影像来源归属**，决定来源可信度（source_status trusted/pending）。
- `user_device_grants / service_account_device_grants → dicom_devices`（0019）——**设备范围授权**，决定谁能看哪台设备的影像。
- `dicom_route_destinations` —— **无任何列引用 dicom_devices**，与设备表零关联。
- `dicom_observed_peers` —— 纯观测，0013 注释明确「inbound association does not reveal the peer's listening port, so these records stay separate from route destinations」（**当时设计者已知晓它与目的地分离的理由**）。

### 1.2 拉取源是「已经统一」的先例

迁移 0032 的注释是全文档最关键的证据：

> "Reuse dicom_devices so source identity, clinical grants and retrieval configuration remain one institution-scoped record."
> （复用 dicom_devices，使来源身份、临床授权和拉取配置保持为一条机构范围内的记录。）

**拉取源没有建新表，而是给 dicom_devices 加了三列**（is_retrieval_source / retrieval_port / retrieval_use_tls）——v0.4.0 时代项目已经做出「对端身份 + 出站配置合一」的决策。

---

## 2. 分开的「业务逻辑」部分（合理之处）

### 2.1 三个概念确实不同，不能简单合并成一张表

| 概念 | 为什么必须不同 |
| --- | --- |
| **入站身份**（dicom_devices） | 决定「谁能访问我的影像」。需要审批流（pending→active）、设备范围授权、来源可信度。**安全边界核心。** |
| **出站目标**（route_destinations） | 决定「我把影像发给谁」。需要发送协议、TLS、认证令牌、健康状态（online/offline）。**发送配置，与授权无关。** |
| **观测对端**（observed_peers） | 连接日志。连入方不暴露监听端口，无法自动补全为可配置对象，故必须独立。**纯观测，不该进配置表。** |

- 一台**入站设备**不一定可发送（例如只推图不接收）；一个**出站目的地**不一定是已批准影像源（例如只收图不推图）。协议差异（DIMSE vs STOW）、认证方式（AE+IP vs TLS+token）也不同。
- 合并成一张表会引入大量 NULL 列和「类型开关」（像 0032 的 is_retrieval_source），语义混乱且难以加约束。

### 2.2 因此「完全合并为一张表」不是目标

**结论：保留多对象是正确的。** 合理的目标不是消灭差异，而是**建立引用关系 + 复用身份**。

---

## 3. 不合理之处（缺陷）

### 3.1 缺陷 A：两个可配置对象零关联，重复录入

**现象**：同一台物理设备（如一台 CT），管理员必须在管理台「设备」tab 批准一次（AE Title + IP），再到 Router 面板新建一个目的地（再填一遍 AE Title + host + port）。改一个不会同步另一个；删一个不会提示另一个。

**代码证据**：
- `dicom_route_destinations` 无 `device_fk` 列、无对 dicom_devices 的外键（grep 确认）。
- `create_destination`（router.rs:152）直接接收完整的 `DestinationInput`（含 AE/host/port），不查 dicom_devices 是否已批准。
- 前端两处独立维护：admin-console.ts 的 `devices` 数组 vs router-panel.ts 的 `destinations` 数组，无共享选择器。

**后果**：AE Title / IP 在系统内出现两份互相独立的真相，管理员维护成本翻倍，且可能「批准了设备但忘了建目的地」或「目的地指向未批准设备」。

### 3.2 缺陷 B：与 0032 先例不一致（不一致的历史演进）

**现象**：拉取源（同样是「出站配置」）已经按「合一」模式设计（复用 dicom_devices 加列），而路由目的地（同样是「出站配置」）却仍独立建表。

**本质**：`retrieval source`（向外拉）与 `route destination`（向外推）在概念上是镜像关系——都是「对端 + 出站参数」。项目对前者选择了统一，对后者选择了分离，**同一问题两种答案**。

### 3.3 缺陷 C：观测对端无法「一键转正」为配置对象

**现象**：`dicom_observed_peers` 记录了谁连过我们（AE + host），这是设备发现的自然来源；但前端没有「从观测对端一键创建/匹配到 dicom_devices」或「一键设为路由目的地」的动作，观测数据只是看板。

**后果**：设备发现与配置之间缺一个「采纳」动作，管理员仍需手工录入本可自动带出的信息。

### 3.4 缺陷 D（次要）：device 与 destination 的状态/生命周期不同步

- 设备 `disabled`（禁用）不影响已配置的路由目的地（仍可被选为发送目标）——语义上「禁用的设备还能向外发图」是否合理？至少当前没有任何联动校验。
- 设备 `deleted`（0019 无删除先例，理论级联）不会级联到目的地。

---

## 4. 合理的目标模型（评估建议）

不合并表，而是**建立「对端身份 → 出站配置」的引用**：

```mermaid
graph TD
  P[对端身份 dicom_devices<br/>AE + IP + 审批 + 授权] -->|可选 device_fk| D[路由目的地<br/>协议 + 端口 + TLS + 令牌]
  P -.可选扩展.-> R[拉取源配置<br/>复用列, 已统一]
  O[观测对端 observed_peers] -.一键采纳.-> P
```

### 4.1 具体设计方向（供后续独立设计文档细化）

1. **`dicom_route_destinations` 增加可选 `device_fk → dicom_devices`**：
   - 建目的地时可「从已批准设备选择」（自动带出 AE Title/IP）或「手工录入」（device_fk 为空，纯外部目标）。
   - 设备禁用/删除时，UI 提示关联目的地受影响（是否级联停用由迁移设计定）。
   - 不要求 device_fk 必填——保留「纯发送目标、非影像源」的合法场景（如转发到外部归档/第三方 AI 服务）。
2. **观测对端 → 设备的「一键采纳」动作**：从 observed_peers 行创建/匹配 dicom_devices（自动带 AE + host，进入 pending 待审批），审批后即可选为目的地——闭环「发现→采纳→授权→发送」。
3. **约束联动（可选，谨慎）**：目的地若关联设备，则 device 状态非 active 时禁止发送（或至少警告），避免「禁用设备仍在发图」。

### 4.2 什么不该做

- ❌ 把三张表合并成一张（业务角色差异真实存在，见 §2）。
- ❌ 在没有独立迁移、权限回归和回退说明时直接改动。当前实现已作为独立治理项用 `0036`/`0037`、数据库测试和发布说明收口，不改变临床 Phase 1—3 的业务定义。

---

## 5. 结论汇总

| 问题 | 判定 |
| --- | --- |
| 三套「对端」对象分开存在 | ✅ 合理业务逻辑（入站身份 / 出站目标 / 观测各有真实差异） |
| 设备与目的地零关联、重复录入 | ❌ 设计缺陷 |
| 拉取源已统一、目的地未统一 | ❌ 不一致的历史演进（0032 先例被搁置） |
| 观测对端无法一键采纳 | ❌ 体验缺陷（次要） |
| 设备禁用不影响目的地 | ⚠️ 语义缺口（需业务决策） |

**一句话**：分开是对的，但「设备」和「路由目的地」之间缺少 `device_fk` 这条本该存在的引用线——0032 迁移证明项目知道「对端身份 + 出站配置合一」的价值，路由目的地是被漏掉的那一半。该缺口现已作为 v0.5.0 的独立治理收口实现，不改变临床 Phase 1→3 的范围和停止线。

---

## 附录：证据索引

| 证据 | 位置 |
| --- | --- |
| dicom_devices 定义 + 设备授权表 | `migrations/0019_clinical_workflow.sql` |
| route_destinations 定义（无 device_fk） | `migrations/0012_dicom_router.sql` |
| observed_peers 定义 + 分离注释 | `migrations/0013_observed_dicom_peers.sql` |
| 拉取源复用 dicom_devices（统一先例） | `migrations/0032_dicom_retrieval.sql` |
| series.source_device_fk 归属 | `migrations/0019` + `pacs-db/src/clinical.rs`（多处 JOIN dicom_devices AND status='active'） |
| 目的地创建（支持可选 device_fk 且服务端校验） | `pacs-web/src/router.rs:create_destination` + `pacs-db/src/router.rs` |
| 管理配置与运行监控分工 | `apps/viewer/src/admin-console.ts`（配置/关联） vs `apps/viewer/src/router-panel.ts`（发送拓扑与健康监控） |

## 6. 落地状态（0036/0037）

本评估提出的第一阶段统一关系已实现，仍保持入站设备、出站目的地和观测记录三种对象分离：

- 迁移 `0036_route_device_links.sql` 为 `dicom_route_destinations` 增加可选 `device_fk`，并通过 `(institution_id, device_fk)` 复合外键保证机构边界。
- 创建/更新目的地时，若提供 `device_fk`，服务端只允许关联 `active` 设备；未关联设备的纯出站目标仍合法。
- Router 目的地响应包含关联设备名称和状态；设备被停用或仍待批准时，管理界面显示影响状态，但不改变纯出站目标语义。
- 新增 `POST /api/v1/router/peers/{id}/adopt`：按观测对端的 AE Title + host 幂等创建或匹配 `dicom_devices`，新记录保持 `pending`，必须经过原有设备批准流程。
- 管理员工作台新增「观测对端」和「Router 目的地」视图：支持观测对端采纳、查看设备状态、从已批准设备自动带出 DIMSE Host/Called AE 创建目的地，以及将设备关联到既有目的地。Calling AE 始终由本机节点配置提供，避免把远端身份错误当作发送方身份。
- 采纳动作记录为设备注册审计事件；目的地创建、更新/关联、删除、批准和健康检查记录统一的 Router 配置审计事件。服务端始终按机构过滤，服务账号不能调用采纳接口。
- PostgreSQL 14 会把复合外键 `ON DELETE SET NULL` 的机构列也置空，因此 `0037` 将物理删除策略修正为 `RESTRICT`：存在关联目的地时必须先解除关联，避免静默断链或非空约束错误。

本次没有合并三张表，也没有把观测到的入站连接误认为可直接出站的目的地。设备禁用仍只阻止其作为影像来源/检索源，关联目的地会显示警告状态；是否在未来强制阻断出站发送，需要单独的业务决策和迁移策略。
