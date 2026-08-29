# Remote PACS API 接口文档

> 文档版本：1.0  
> 代码基线：v1.0.0（2026-08-28 当前仓库实现）
> 适用对象：管理员前端、医生工作站、院内系统集成方、自动化运维程序

## 1. 概述

Remote PACS 将影像查看器与业务窗口解耦：查看器负责影像显示、标注和分割；管理员及医生业务窗口通过 HTTP API 完成账号、设备权限、待诊队列和报告工作。外部系统也可通过 JWT 或服务账号 API Key 调用相应接口。

本文以当前代码为准。运行实例还提供 `GET /api/v1/openapi.json`，但 OpenAPI 主要用于自动检测和交互调试，不一定完整描述所有 Viewer 内部接口；本文是完整的人工集成参考。

### 1.1 API 入口

假设服务器地址为 `https://pacs.example.com`：

| 前缀 | 用途 |
| --- | --- |
| `/api/v1` | 管理、临床业务、服务账号、导入导出、路由、生命周期 |
| `/auth` 或 `/api/v1/auth` | 用户登录、刷新令牌、退出、修改密码；两者功能相同 |
| `/api` | Viewer 工作列表、标注、分割 |
| `/api/dicom` | DICOM 标签修订与版本历史 |
| `/dicomweb` | QIDO-RS、WADO-RS、STOW-RS |
| `/healthz`、`/readyz` | 进程存活与数据库/存储就绪探针（无需认证） |
| `/api-checker` | 浏览器 API 检测中心 |

生产环境应只通过 HTTPS 暴露接口。若部署使用自签发 CA，调用方应将该 CA 导入系统或客户端信任库；不要长期使用 `curl -k` 跳过证书验证。

## 2. 通用约定

### 2.1 用户 JWT 认证

除登录等公开端点外，请求一般携带：

```http
Authorization: Bearer <access_token>
```

登录示例：

```bash
curl --request POST 'https://pacs.example.com/api/v1/auth/login' \
  --header 'Content-Type: application/json' \
  --data '{"username":"doctor.a","password":"your-password"}'
```

成功响应包含 `access_token`、`refresh_token` 和 `user`。访问令牌用于业务 API，刷新令牌仅用于刷新和退出。客户端不应记录或通过 URL 传递任何令牌。

### 2.2 服务账号 API Key

后端集成程序可使用管理员创建的服务账号密钥：

```http
Authorization: Bearer pacs_sk_<secret>
```

API Key 只在创建时完整返回一次，应立即存入密钥管理系统。当前 Scope：

| Scope | 能力 |
| --- | --- |
| `search` | 查询范围 |
| `read` | 读取范围 |
| `upload` | 导入及 STOW 上传 |
| `export` | 导出影像 |
| `route` | DICOM 路由管理和发送 |
| `admin` | 生命周期管理 |

服务账号 Scope 不等于用户角色，也不具备医生的设备授权模型。仅在接口明确支持 API Key 时使用；账号管理、工作列表、报告和 Viewer 人工操作使用用户 JWT。

### 2.3 数据格式

- JSON 请求使用 `Content-Type: application/json`，响应通常为 JSON。
- ID 字段应按接口定义使用整数或 UUID，UUID 示例：`550e8400-e29b-41d4-a716-446655440000`。
- `study_uid`、`series_uid`、`sop_uid` 是 DICOM UID 字符串，不能当作数字处理。
- 日期使用 `YYYY-MM-DD`；时间使用带时区的 RFC 3339，例如 `2026-08-09T10:30:00+08:00`。
- 可选字段一般可省略或传 `null`；不要用空字符串代替 `null`，除非字段明确允许。
- 布尔值必须是 JSON `true`/`false`。
- 路径中的 DICOM UID、病人 ID 等动态值应做 URL 编码。
- 列表接口的分页方式并未完全统一，应以各接口说明为准；不要假设存在全局 cursor。

### 2.4 状态码与错误

常见状态码：`200` 成功、`201` 创建成功、`204` 无响应体、`400` 参数错误、`401` 未认证、`403` 权限不足、`404` 不存在或不可见、`409` 版本/状态冲突、`422` 请求体校验失败、`500` 服务端错误。

新版临床接口通常返回：

```json
{"error":{"code":"conflict","message":"工作项已被其他医生领取"}}
```

部分旧接口返回：

```json
{"error":"错误说明"}
```

客户端应同时兼容 `error.message` 和字符串 `error`。为防止泄露病人或影像是否存在，无设备权限的临床资源通常也返回 `404`，而不是 `403`。

### 2.5 并发控制

工作项和报告采用 `revision` 乐观锁。先读取最新对象，再把其 `revision` 随写请求提交。收到 `409` 后应重新读取数据，不应盲目重试旧请求。

## 3. 角色与设备可见范围

系统角色是固定枚举：

| 角色 | 查看影像 | 上传 | 写报告 | 账号管理 | DICOM 标签修订 |
| --- | ---: | ---: | ---: | ---: | ---: |
| `admin` | 是 | 是 | 权限层面是；临床签发流程仅接受医师 | 是 | 是 |
| `radiologist` | 是 | 否 | 是 | 否 | 仅查看修订历史 |
| `technician` | 是 | 是 | 否 | 否 | 是 |
| `viewer` | 是 | 否 | 否 | 否 | 否 |

非管理员的影像可见性还受 Device Grant 限制。例如给医生 A 授予 CT1、CT2、MR1，则其工作列表、Viewer 查询、DICOMweb 读取、标注和分割只能访问来源属于这三台设备的影像。

设备由 DIMSE Calling AE Title 与来源 IP 识别。首次出现的设备为 `pending`，批准前医生不可见；可将设备设为 `disabled`。无法自动归属的历史数据标记为 `legacy_unattributed`，默认仅管理员可见。管理员可以手工解决 Series 的来源设备。

## 4. 认证 API

以下路径可在 `/auth` 或 `/api/v1/auth` 下调用。

| 方法与路径 | 认证 | 请求体 | 说明 |
| --- | --- | --- | --- |
| `POST /login` | 无 | `username`, `password` | 登录并取得两种令牌和用户信息 |
| `POST /refresh` | 无 | `refresh_token` | 轮换/刷新令牌 |
| `POST /logout` | 无 | `refresh_token` | 撤销刷新会话 |
| `POST /change-password` | 无 | `username`, `old_password`, `new_password` | 修改自己的密码 |

```json
{
  "username": "doctor.a",
  "password": "StrongPassword"
}
```

登录响应的用户对象包含整数 `id`、`institution_id`、`username`、`display_name`、`role`、`is_active`、`must_change_password`、`last_login_at`、`created_at` 等字段。管理员重置密码后，用户的 `must_change_password` 会变为 `true`。

## 5. 管理员 API

本节 Base URL 为 `/api/v1`，要求管理员 JWT（`ManageUsers`）。

### 5.1 角色与用户

| 方法与路径 | 请求 | 说明 |
| --- | --- | --- |
| `GET /roles` | — | 获取固定角色列表 |
| `GET /users` | — | 获取本机构全部用户 |
| `POST /users` | 见下 | 创建用户并可一次性分配设备 |
| `PATCH /users/{user_id}` | 可选 `display_name`, `role`, `is_active` | 修改用户 |
| `GET /users/{user_id}/device-grants` | — | 查询设备授权 |
| `PUT /users/{user_id}/device-grants` | `device_ids` | 全量替换设备授权，不是增量追加 |
| `POST /users/{user_id}/reset-password` | `temporary_password` | 管理员重置密码 |
| `POST /users/{user_id}/revoke-sessions` | — | 撤销该用户全部会话 |

创建用户：

```json
{
  "username": "doctor.a",
  "display_name": "张医生",
  "role": "radiologist",
  "temporary_password": "TemporaryStrongPassword",
  "device_ids": [
    "550e8400-e29b-41d4-a716-446655440000",
    "b3c0f88c-d7c0-4a64-8a2e-215b80e164eb"
  ]
}
```

替换授权：

```json
{"device_ids":["550e8400-e29b-41d4-a716-446655440000"]}
```

传空数组表示清空全部设备授权。用户名会规范化为小写，长度为 3～64，只允许小写字母、数字、`.`、`_`、`-`，且首字符须为字母或数字。

### 5.2 来源设备

| 方法与路径 | 请求/查询 | 说明 |
| --- | --- | --- |
| `GET /devices` | `status` 可选 | 列出发现的来源设备 |
| `POST /devices/{device_id}/approve` | `name`, `modality_hint` | 批准并命名设备 |
| `PATCH /devices/{device_id}` | `status` | 设为 `active` 或 `disabled` |
| `POST /series/{series_uid}/resolve-source` | `device_id` | 手工指定 Series 的来源 |

```json
{"name":"CT 1号机","modality_hint":"CT"}
```

设备过滤 `status` 应使用服务返回的状态值（主要为 `pending`、`active`、`disabled`）。手工归属会影响该 Series 此后的权限判断，操作前应核实来源。

### 5.3 工作量报表

| 方法与路径 | 查询 | 说明 |
| --- | --- | --- |
| `GET /workload` | `date_from=YYYY-MM-DD`, `date_to=YYYY-MM-DD` | 按机构本地时区聚合医生、审核人和技师工作量 |

仅管理员可调用。响应按用户返回草稿、待审核、审核中、已签发状态报告数，签发版本数、完成审核数、被审核人修改次数及申请单创建数。日期范围包含起止两天；起始日期晚于结束日期返回 `400`。

## 6. 检查申请、医生工作列表与报告

Base URL 为 `/api/v1`。申请单由 `technician` 或 `admin` 创建、编辑和绑定；`radiologist` 只读，且按 Study 查询时仍受设备授权限制。领取、释放和写报告要求 `radiologist`；报告必须由作者提交，再由具备 `review_report` 显式权限、拥有对应设备范围且不是作者本人的审核人签发。

### 6.1 检查申请单

| 方法与路径 | 请求/查询 | 说明 |
| --- | --- | --- |
| `GET /exam-requests` | `status`, `limit`, `offset` 可选 | 列出机构内申请单，可按 `pending`、`executed`、`completed` 筛选 |
| `POST /exam-requests` | 患者信息、检查请求、临床指征 | 创建待执行申请单 |
| `PUT /exam-requests/{request_id}` | 完整申请内容与 `revision` | 仅可编辑待执行申请单 |
| `GET /exam-requests/study-candidates` | `query`, `limit` 可选 | 搜索未绑定、非隔离区且已有实例的 Study |
| `POST /exam-requests/{request_id}/bind` | `study_uid`, `revision` | 手动绑定已入库检查并置为 `executed` |
| `GET /exam-requests/study/{study_uid}` | — | 读取指定可访问检查的申请信息，无申请单时返回 `null` |
| `POST /exam-requests/study/{study_uid}` | `modality`, `body_part`, `request_type`, `clinical_indication`, `scheduled_at` 可选 | 直接为已有检查开具并立即关联申请单；患者快照由服务端读取，成功状态为 `executed`（已有签发报告时为 `completed`） |

创建示例：

```json
{
  "patient_id": "P-20260819-016",
  "patient_name": "林海",
  "patient_birth_date": "1977-05-12",
  "patient_sex": "M",
  "modality": "MR",
  "body_part": "上腹部",
  "request_type": "平扫+增强",
  "clinical_indication": "上腹部隐痛两月，肝功能指标异常，进一步评估肝脏占位。",
  "scheduled_at": "2026-08-20T02:30:00Z"
}
```

绑定示例：

```json
{"study_uid":"1.2.840.113619.2.55.3.123","revision":1}
```

已有检查直接开具示例（请求体不含患者字段，患者和 Study 归属由服务端校验）：

```json
{
  "modality": "CT",
  "body_part": "胸部",
  "request_type": "增强",
  "clinical_indication": "胸痛，排除肺栓塞"
}
```

同一 Study 只能绑定一张申请单。报告审核签发后，绑定的 `executed` 申请单会在同一数据库事务内自动变为 `completed`。

### 6.2 待诊工作列表

| 方法与路径 | 请求/查询 | 说明 |
| --- | --- | --- |
| `GET /worklist` | `date=YYYY-MM-DD`, `status` 可选 | 获取设备授权过滤后的待诊序列 |
| `POST /worklist/{work_id}/claim` | `revision` | 排他领取工作项 |
| `POST /worklist/{work_id}/release` | `revision` | 释放自己的工作项 |
| `POST /worklist/{work_id}/assign` | `doctor_id`, `revision` | 管理员指派医生 |
| `GET /studies/{study_uid}/clinical-context` | — | 获取打开 Viewer/报告窗口需要的上下文 |

```json
{"revision":1}
```

```json
{"doctor_id":42,"revision":1}
```

领取是排他的。两位医生提交相同旧 `revision` 时只有一位成功，另一位收到冲突响应。建议医生端进入病人后先领取，并在离开未完成任务时释放。

### 6.3 Study 影像质控

| 方法与路径 | 请求/查询 | 说明 |
| --- | --- | --- |
| `GET /study-qc` | `status`, `limit`, `offset` 可选 | 技师/管理员质控队列；无记录的兼容状态显示为 `received` |
| `GET /studies/{study_uid}/qc` | — | 获取当前质控状态和 `revision` |
| `PUT /studies/{study_uid}/qc` | `revision`, `status`, `error_type`, `comment` | 技师或管理员执行质控状态转移 |
| `GET /studies/{study_uid}/qc/events` | — | 获取不可变质控事件轨迹 |

第一阶段兼容策略是：历史或尚无 `study_qc` 行的 Study 继续进入普通队列；`qc_pending` 和 `qc_passed` 也不拦截；只有 `qc_failed`、`waiting_resend`、`needs_manual_review` 明确异常状态退出普通医生队列。医生即使获得 `view_abnormal_studies` 也只有异常影像查看权，不获得领取、创建报告或签发权限。

异常状态必须同时提供 `error_type` 与 `comment`。所有写操作使用 `revision` 乐观锁，非法状态跳转或过期版本返回 `409`。

```json
{
  "revision": 1,
  "status": "qc_failed",
  "error_type": "missing_series",
  "comment": "缺少薄层序列，已联系设备补传"
}
```

### 6.4 报告

| 方法与路径 | 请求/查询 | 说明 |
| --- | --- | --- |
| `GET /reports` | 必填 `study_uid` | 查询指定 Study 的报告 |
| `POST /reports` | `study_uid`, `covered_series_uids` | 为 Study 创建报告 |
| `PUT /reports/{report_id}/draft` | `revision`, `findings`, `impression`, `recommendation` | 保存草稿 |
| `POST /reports/{report_id}/ai-draft` | `revision`, `idempotency_key` | 基于服务端结构化快照生成自然语言候选；不会自动保存、提交或签发 |
| `POST /reports/{report_id}/ai-runs/{run_id}/apply` | — | 报告草稿保存成功后标记医生已采用该 AI 候选 |
| `POST /reports/{report_id}/submit` | `revision` | 作者提交审核 |
| `POST /reports/{report_id}/review/start` | `revision` | 非作者审核人领取审核 |
| `POST /reports/{report_id}/review/approve` | `revision`, `modified`, `content`, `review_comment` | 审核通过并签发；可记录审核人修正 |
| `POST /reports/{report_id}/review/return` | `revision`, `reason` | 当前审核人退回原作者修改；原因必填 |
| `GET /reports/{report_id}/review-events` | — | 查询审核事件轨迹 |
| `POST /reports/{report_id}/sign` | `revision` | 旧客户端兼容端点，固定拒绝作者直签 |
| `POST /reports/{report_id}/amendments` | `reason` | 对已签发报告发起修订 |
| `GET /reports/{report_id}/versions` | — | 获取不可变版本历史 |

### 6.5 机构 LLM 配置（管理员）

| 方法与路径 | 请求/响应 | 说明 |
| --- | --- | --- |
| `GET /institution/settings` | 响应含 `review_required` 和脱敏的 `llm` | 读取当前机构的审核开关、provider、Base URL、模型和 API key 配置状态；永远不返回密钥原文 |
| `PATCH /institution/settings` | `review_required`，可选 `llm` | 管理员更新机构设置；API key 只在新增或替换时提交，留空保持原密钥，`clear_api_key=true` 清除 |

LLM 配置示例（`Base URL` 可以是任意受信任的 OpenAI-compatible 服务）：

```json
{
  "review_required": true,
  "llm": {
    "enabled": true,
    "provider": "openai_compatible",
    "base_url": "https://api.deepseek.com/v1",
    "model": "deepseek-chat",
    "api_key": "仅在新增或替换密钥时提交",
    "clear_api_key": false
  }
}
```

响应中的 `llm.api_key_configured` 和 `llm.api_key_hint` 仅用于显示状态（例如“末四位 xxxx”）。服务端使用既有 `PACS_JWT_SECRET` 派生的 AES-256-GCM 密钥加密 API key；轮换 JWT secret 后需要重新录入机构 LLM 密钥。LLM 开关、provider 和模型变更均写入机构审计。LLM 未配置或上游不可用时，报告仍可走人工书写和原有审核流程。

创建报告：

```json
{
  "study_uid": "1.2.840.113619.2.55.3.123",
  "covered_series_uids": ["1.2.840.113619.2.55.3.123.1"]
}
```

保存草稿：

```json
{
  "revision": 3,
  "findings": "双肺纹理清晰，未见明显实变影。",
  "impression": "胸部 CT 未见明显急性异常。",
  "recommendation": "结合临床，必要时随访。"
}
```

标准状态流为 `draft → submitted → under_review → signed`，或 `under_review → returned → submitted`。作者只能保存草稿和提交审核，不能审核自己的报告；审核人可不修改直接签发、提交完整修正后签发，或填写原因退回作者。`returned` 期间仅原作者可编辑，工作项不能释放或转派，作者修改后必须重新送审，旧 `/sign` 端点不能绕过审核。签发后正文不应直接覆盖；需先以 `{"reason":"补充临床信息后修订"}` 发起 amendment，再保存新版本。第三方系统应保留版本关系，而不是只缓存最新文本。

## 7. Viewer 数据 API

Base URL 为 `/api`，要求具有 `ViewImages` 的用户 JWT，并执行设备范围过滤。

| 方法与路径 | 查询 | 说明 |
| --- | --- | --- |
| `GET /patients` | `query`, `limit`, `offset` | 搜索可见病人 |
| `GET /patients/{patient_id}/studies` | — | 获取病人的可见检查 |
| `GET /studies/{study_uid}/series` | — | 获取检查下的可见 Series |

典型流程：搜索病人 → 获取 Study → 获取 Series → 使用 DICOMweb 获取 metadata/instance/frame。`limit`、`offset` 只适用于明确提供它们的端点。

### 7.1 个人窗宽窗位预设

个人预设绑定当前 JWT 用户并按 DICOM 模态分类，不会修改影像自身的 Window Center/Width 标签。

| 方法与路径 | 说明 |
| --- | --- |
| `GET /api/window-presets` | 列出当前用户的全部个人预设 |
| `POST /api/window-presets` | 保存新的个人预设 |
| `PATCH /api/window-presets/{preset_id}` | 重命名当前用户的预设 |
| `DELETE /api/window-presets/{preset_id}` | 删除当前用户的预设 |

创建请求示例：

```json
{"modality":"CT","name":"我的肺窗","center":-600,"width":1500,"function":"LINEAR"}
```

`function` 仅接受 `LINEAR`、`LINEAR_EXACT` 或 `SIGMOID`。同一用户、同一模态下的名称不区分大小写且不能重复；重名返回 `409`。重命名请求只提交 `{"name":"新名称"}`，其他用户的预设按不存在返回 `404`。

## 8. 共享标注 API

Base 路径：`/api/studies/{study_uid}/series/{series_uid}/annotations`。要求可查看目标设备影像。

| 方法与路径 | 说明 |
| --- | --- |
| `GET .../annotations?since=<RFC3339>` | 获取全部或指定时间后的变更 |
| `POST .../annotations` | 新建标注 |
| `PATCH .../annotations/{annotation_id}` | 乐观锁更新或软删除 |

创建示例：

```json
{
  "id": "3ae46967-3255-49d8-aa90-33d850955d57",
  "schema_version": 1,
  "kind": "length",
  "coordinate_space": "image",
  "sop_instance_uid": "1.2.3.4.5",
  "frame_number": 1,
  "mpr_plane": null,
  "geometry": {"start":[120.5,80.0],"end":[183.2,94.5]}
}
```

更新示例：

```json
{
  "expected_revision": 2,
  "geometry": {"start":[121.0,80.0],"end":[185.0,95.0]},
  "deleted": false
}
```

`geometry` 的结构由 `kind` 和 Viewer 工具约定；同步客户端应保存未知字段，并以服务端 revision 处理冲突。

## 9. 分割 API

Base 路径：`/api/studies/{study_uid}/series/{series_uid}/segmentations`。

| 方法与路径 | 说明 |
| --- | --- |
| `GET /segmentations` | 列出分割项目 |
| `POST /segmentations` | 创建项目及初始 Segment |
| `DELETE /segmentations/{project_id}` | 删除项目 |
| `GET /segmentations/{project_id}/segments` | 列出 Segment |
| `PATCH /segmentations/{project_id}/segments/{segment_id}` | 更新 Segment 元数据 |
| `GET /segmentations/{project_id}/masks` | 获取项目 Mask |
| `PUT /segmentations/{project_id}/segments/{segment_id}/mask` | 写入单个 Mask |
| `GET /segmentations/{project_id}/segments/{segment_id}/masks` | 获取指定 Segment 的 Mask |
| `PUT /segmentations/{project_id}/segments/{segment_id}/masks` | 批量写入 Mask |

创建示例：

```json
{
  "id": "ae0f7398-c574-439b-86c2-4304281862a9",
  "segment_id": 1,
  "name": "肺结节分割",
  "segment_label": "Nodule",
  "segment_description": "右肺上叶结节",
  "color": [255, 64, 64],
  "algorithm_type": "MANUAL",
  "tags": {"source":"viewer"}
}
```

Mask 示例：

```json
{
  "sop_instance_uid": "1.2.3.4.5",
  "frame_number": 1,
  "rows": 512,
  "cols": 512,
  "encoding": "rle-v1",
  "data_base64": "AAECAwQ...",
  "expected_revision": 0
}
```

当前编码仅支持 `rle-v1`。`frame_number` 与 DICOMweb 一致从 1 开始；`color` 为 `[R,G,B]`，每项 0～255。大体积 Mask 请求应遵守部署侧 body size 限制。

## 10. DICOM 标签修订 API

Base URL 为 `/api/dicom`。标签修改需要 `EditDicomTags`；修订历史需要 `ViewDicomRevisions`。

| 方法与路径 | 说明 |
| --- | --- |
| `GET /schema` | 获取允许修改的标签与规则 |
| `POST /transformations/preview` | 预演变更，返回 job 与确认令牌 |
| `GET /transformations` | 列出转换任务 |
| `POST /transformations` | 使用确认令牌提交执行 |
| `GET /transformations/{job_id}` | 获取任务状态 |
| `GET /instances/by-sop/{sop_uid}/revisions` | 按 SOP UID 查历史 |
| `GET /instances/{logical_id}/revisions` | 按内部逻辑 ID 查历史 |
| `POST /instances/{logical_id}/rollback` | 预演回滚到指定版本 |

预演：

```json
{
  "mode": "clinical_correction",
  "target": {"target_type":"study","key":"1.2.3.4"},
  "rules": [],
  "reason": "修正登记信息"
}
```

确认执行：

```json
{"job_id":"550e8400-e29b-41d4-a716-446655440000","confirmation_token":"one-time-token"}
```

回滚预演：

```json
{"version_id":123,"reason":"撤销错误修订"}
```

目标类型为 `patient`、`study`、`series` 或 `instance`。调用方应先读取 `/schema` 构造规则；预演结果确认无误后再提交，不应自行假定可编辑标签。

## 11. 导入与导出 API

Base URL 为 `/api/v1`。导入支持用户 `UploadImages` 或 API Key `upload`；导出支持用户 `ViewImages` 或 API Key `export`。

### 11.1 分块导入

| 方法与路径 | 说明 |
| --- | --- |
| `POST /imports` | 创建导入任务 |
| `POST /imports/{job_id}/files` | 登记一个待上传文件 |
| `PUT /imports/{job_id}/files/{upload_id}?offset=N` | 上传原始二进制 chunk |
| `POST /imports/{job_id}/complete` | 完成并开始处理 |
| `GET /imports/{job_id}` | 查询状态 |
| `DELETE /imports/{job_id}` | 取消任务 |

```json
{"idempotency_key":"his-order-20260809-001"}
```

```json
{
  "relative_name": "study/series/image0001.dcm",
  "size": 1048576,
  "sha256": "可选的十六进制SHA-256"
}
```

Chunk 请求体不是 JSON：

```bash
curl --request PUT \
  'https://pacs.example.com/api/v1/imports/<job_id>/files/<upload_id>?offset=0' \
  --header 'Authorization: Bearer <token-or-api-key>' \
  --header 'Content-Type: application/octet-stream' \
  --data-binary '@image0001.dcm'
```

后续 chunk 的 `offset` 必须对应服务端期望偏移。网络失败后先查询任务/上传状态，再决定续传位置。

### 11.2 导出

| 方法与路径 | 说明 |
| --- | --- |
| `POST /exports` | 创建 Study 或 Series 导出任务 |
| `GET /exports/{job_id}` | 查询状态 |
| `DELETE /exports/{job_id}` | 取消任务 |
| `GET /exports/{job_id}/download` | 下载已完成的导出包 |

```json
{
  "study_instance_uid": "1.2.3.4",
  "series_instance_uid": null,
  "idempotency_key": "download-order-001"
}
```

下载接口返回二进制内容。客户端应读取响应的 `Content-Type` 和 `Content-Disposition`，不要把响应按 JSON 解析。

## 12. DICOM 路由 API

Base URL 为 `/api/v1/router`。要求管理员 JWT 或 API Key `route` Scope。

| 方法与路径 | 说明 |
| --- | --- |
| `GET /node` | 获取本地路由节点信息 |
| `GET /destinations` | 列出目标端 |
| `POST /destinations` | 创建目标端 |
| `PUT /destinations/{id}` | 更新目标端；`device_id` 省略时保持关联，显式 `null` 时解除关联 |
| `DELETE /destinations/{id}` | 删除目标端 |
| `POST /destinations/{id}/test` | 测试连通性 |
| `POST /destinations/{id}/approve` | 批准目标端 |
| `GET /peers?limit=N` | 获取观察到的 DIMSE 对端 |
| `POST /peers/{id}/adopt` | 以管理员 JWT 将观测对端采纳为待批准设备；服务账号不可调用 |
| `GET /series?limit=N` | 获取可发送 Series |
| `GET /rules` / `POST /rules` | 列出/创建路由规则 |
| `PUT /rules/{id}` / `DELETE /rules/{id}` | 更新/删除规则 |
| `POST /send` | 手工发送 Study 或 Series |
| `GET /deliveries?limit=N` | 获取投递记录 |
| `POST /deliveries/{id}/replay` | 重放失败投递 |

目标端支持 `dimse` 和 `stow`：

```json
{
  "name": "院内归档节点",
  "device_id": "550e8400-e29b-41d4-a716-446655440000",
  "protocol": "dimse",
  "enabled": true,
  "host": "10.10.1.20",
  "port": 104,
  "called_ae_title": "ARCHIVE",
  "calling_ae_title": "REMOTE_PACS",
  "use_tls": false,
  "stow_url": null,
  "auth_token": null,
  "ca_pem": null
}
```

`device_id` 可选，表示该出站目的地与本机构某个已启用设备是同一物理对端；它不会把入站设备、出站目的地和观测记录合并成同一对象。服务端只接受本机构 `active` 设备；创建 DIMSE 目标时可以由关联设备补齐空缺的 `host` 和 `called_ae_title`，`calling_ae_title` 始终表示本机发送方，不能从远端设备身份推断。响应增加 `device_id`、`device_name`、`device_status`。纯外部归档、STOW 服务或其他只出站目标可以保持不关联。

目的地关联设备后，物理删除设备会被数据库外键拒绝；管理员必须先通过 `PUT /destinations/{id}` 发送 `"device_id": null` 解除关联。设备被停用时，响应仍返回设备状态供界面警告；当前版本不自动删除目的地，也不静默断链。

STOW 目标使用 `stow_url`，可选 `auth_token` 和 `ca_pem`。读取目标端时密钥和 CA 原文不会回传，仅返回是否已配置的标志。DIMSE C-ECHO 与 STOW OPTIONS 健康检查均采用 5 秒请求上限，避免慢对端无限占用管理请求。

观测对端采纳请求示例：

```json
{"name":"CT 机房一号","modality_hint":"CT"}
```

采纳以 Calling AE Title + 来源地址幂等匹配/创建设备，新设备保持 `pending`，仍需走原设备批准流程。该动作属于人工身份确认入口，只接受管理员用户 JWT，具有 `route` Scope 的服务账号不能调用。

路由规则：

```json
{
  "destination_id": "550e8400-e29b-41d4-a716-446655440000",
  "name": "CT 自动归档",
  "priority": 100,
  "enabled": true,
  "source_ae_title": "CT1",
  "modality": "CT",
  "body_part_examined": null,
  "study_description": null,
  "series_description": null,
  "tag_matches": {}
}
```

手工发送：

```json
{
  "destination_id": "550e8400-e29b-41d4-a716-446655440000",
  "study_instance_uid": "1.2.3.4",
  "series_instance_uid": null
}
```

新目标需经过批准后用于正式投递。`priority` 决定规则匹配次序；部署方应避免多个规则产生意外重复发送。

### 12.1 外部 PACS 查询与拉取

Base URL 为 `/api/v1/retrieval`，仅管理员 JWT 可用。浏览器只提交设备 UUID 和查询条件；外部地址、AE Title、端口及 TLS 配置始终由服务端从本机构的已批准设备记录解析。

| 方法与路径 | 说明 |
| --- | --- |
| `GET /sources` | 列出已启用的外部 PACS 检索源 |
| `PUT /sources/{device_id}` | 启用、停用或更新检索端口/TLS |
| `POST /sources/{device_id}/query` | 通过 Study Root C-FIND 查询远端检查 |
| `POST /sources/{device_id}/move` | 创建持久化 Study Root C-MOVE 拉取任务，返回 `202` |
| `GET /jobs` | 列出最近 100 个拉取任务及 Pending 进度 |
| `GET /jobs/{job_id}` | 查询单个拉取任务 |
| `POST /jobs/{job_id}/cancel` | 取消排队任务或向运行中任务发送合作式 C-CANCEL |

启用检索源：

```json
{
  "enabled": true,
  "port": 104,
  "use_tls": false,
  "ca_pem": null
}
```

查询条件均可选；日期使用 `YYYY-MM-DD`：

```json
{
  "patient_id": "P-2026",
  "accession_number": null,
  "study_date_from": "2026-08-01",
  "study_date_to": "2026-08-20",
  "modality": "CT"
}
```

创建拉取任务：

```json
{"study_instance_uid":"1.2.840.113619.2.55.3.604688.1"}
```

`POST /move` 不等待远端传输完成，而是返回通用后台任务对象。`status` 依次为 `queued`、`running` 和终态 `succeeded`、`failed` 或 `cancelled`；`progress_completed/progress_total` 表示已处理子操作，`result` 保存 DIMSE `remaining/completed/failed/warning` 计数。运行中取消会设置 `cancel_requested`，worker 在当前 association 上发送 C-CANCEL，并在收到远端取消终态后结束任务。

外部 PACS 必须把 C-STORE 回推到本机 AE；回传实例继续进入现有幂等入库、来源设备归属和机构授权链路。作为 C-MOVE SCP 时，服务端只允许本机 AE 或机构内 active 且已配置端口的目的 AE；未知目的地返回标准 `0xA801 Move Destination Unknown`，不会尝试把请求中的 AE 当作网络地址。

## 13. 生命周期 API

Base URL 为 `/api/v1/lifecycle`。要求管理员 JWT 或 API Key `admin` Scope。这些接口可能移动或永久清除影像，应只供受控管理程序使用。

| 方法与路径 | 说明 |
| --- | --- |
| `GET /summary` | 各存储层级、占用和 hold/purge 汇总 |
| `GET /jobs` | 生命周期后台任务 |
| `GET /policies` / `POST /policies` | 列出/创建策略 |
| `PUT /policies/{id}` / `DELETE /policies/{id}` | 更新/删除策略 |
| `POST /policies/{id}/preview` | 预演策略 |
| `POST /policies/{id}/run` | 执行策略 |
| `GET /studies` | 获取生命周期 Study 列表 |
| `POST /studies/{study_uid}/move` | 移动存储层级 |
| `POST /studies/{study_uid}/restore` | 恢复到热存储 |
| `POST /studies/{study_uid}/holds` | 创建法律保留 |
| `GET /holds` / `DELETE /holds/{id}` | 列出/释放保留 |
| `GET /purge-requests` / `POST /purge-requests` | 列出/创建清除申请 |
| `POST /purge-requests/{id}/approve` | 批准并设置宽限期 |
| `POST /purge-requests/{id}/reject` | 拒绝申请 |
| `GET /events` | 查询生命周期事件 |

策略：

```json
{
  "name": "两年前 CT 转冷存储",
  "priority": 100,
  "enabled": false,
  "target_tier": "cold",
  "modalities": ["CT"],
  "study_date_before": "2024-08-09",
  "last_accessed_before": null,
  "tag_matches": {},
  "minimum_study_bytes": null,
  "minimum_storage_used_percent": 80.0
}
```

新策略必须先保持 `enabled:false` 创建并调用 preview；定义变化后需要重新预演，只有当前定义已预演才能启用。层级值为 `hot`、`cold`、`quarantine`。

移动、保留、清除：

```json
{"target_tier":"cold"}
```

```json
{"reason":"医疗纠纷证据保全","expires_at":"2027-08-09T00:00:00+08:00"}
```

```json
{"study_instance_uid":"1.2.3.4","reason":"依法超过保存期限"}
```

```json
{"grace_hours":168}
```

清除是审批加宽限期流程，而不是即时删除。存在有效 Legal Hold 的 Study 不应被清除。执行前应通过 preview、事件记录及备份策略完成复核。

## 14. 服务账号管理

Base URL 为 `/api/v1`。管理接口要求管理员 JWT。

| 方法与路径 | 说明 |
| --- | --- |
| `GET /service-accounts` | 列出服务账号 |
| `POST /service-accounts` | 创建服务账号 |
| `POST /service-accounts/{account_id}/keys` | 创建密钥，完整 secret 只返回一次 |
| `DELETE /service-accounts/{account_id}/keys/{key_id}` | 撤销密钥 |
| `DELETE /service-accounts/{account_id}` | 停用服务账号 |
| `GET /service-auth/whoami` | 使用 API Key 检查身份和 Scope |
| `GET /openapi.json` | 获取机器可读 API 定义 |

创建服务账号时会同时创建第一把密钥：

```json
{
  "name": "HIS 影像导出服务",
  "scopes": ["export"],
  "expires_at": "2027-08-09T00:00:00+08:00"
}
```

成功响应为 `account`、`key_id`、`api_key`；其中 `api_key` 只展示一次。新增密钥的请求体只有可选 `expires_at`：

```json
{"expires_at":"2027-08-09T00:00:00+08:00"}
```

建议每个外部系统独立账号、按最小权限分配 Scope、定期轮换密钥，并在轮换验证成功后撤销旧 key。

## 15. DICOMweb

Base URL 为 `/dicomweb`。读取要求用户 JWT `ViewImages` 并执行设备过滤；STOW 支持具有上传权限的用户 JWT 或 API Key `upload`。

| 标准 | 方法与路径 | 响应 |
| --- | --- | --- |
| QIDO-RS | `GET /studies` | `application/dicom+json`，无结果可能为 `204` |
| QIDO-RS | `GET /studies/{study_uid}/series` | DICOM JSON |
| QIDO-RS | `GET /studies/{study_uid}/series/{series_uid}/instances` | DICOM JSON |
| WADO-RS | `GET /studies/{study_uid}/series/{series_uid}/instances/{sop_uid}` | `application/dicom` |
| WADO-RS | `GET .../{sop_uid}/metadata` | DICOM JSON metadata |
| WADO-RS | `GET .../{sop_uid}/frames/{frames}` | `multipart/related` |
| STOW-RS | `POST /studies` | 存储 DICOM 实例 |

帧编号从 1 开始，多个帧用逗号分隔，例如 `/frames/1,2,5`。帧响应是 multipart，调用方必须按响应头中的 boundary 解析，不能直接把整个 body 当成单张图片。

STOW 示例：

```http
POST /dicomweb/studies HTTP/1.1
Authorization: Bearer pacs_sk_xxx
Content-Type: multipart/related; type="application/dicom"; boundary=DicomBoundary

--DicomBoundary
Content-Type: application/dicom

<DICOM bytes>
--DicomBoundary--
```

QIDO 查询和 DICOM JSON 遵循 DICOMweb 标签对象格式。调用方应使用响应的实际 `Content-Type`，尤其注意 `204` 没有 JSON body。

## 16. API 检测中心

## 15. Viewer 快捷键偏好

主 Viewer 的快捷键按账号和操作系统平台分别保存，服务端只保存用户主动修改的覆盖项：

```http
GET /api/v1/preferences/hotkeys
PATCH /api/v1/preferences/hotkeys
Content-Type: application/json
Authorization: Bearer TOKEN
```

更新请求示例：

```json
{
  "platform": "macos",
  "schema_version": 1,
  "overrides": { "capture-pane": "P", "capture-select": "Meta+P" },
  "expected_revision": 2
}
```

`expected_revision` 不匹配时返回 `409`，避免多台设备静默覆盖。接口只允许当前登录用户访问；快捷键变更审计仅记录 action ID、平台和 revision，不记录患者数据。

浏览器访问：

```text
https://pacs.example.com/api-checker
```

检测中心会读取 `/api/v1/openapi.json` 并补充内部路由，支持：

1. 使用用户名和密码登录并自动携带访问令牌；
2. 查看接口列表、填写 path/query/body 后单独发送请求；
3. 对受保护路由做认证防护扫描；
4. 对 GET 接口执行冒烟检测；
5. 生成 cURL 命令；
6. 导出 JSON 检测结果。

建议的验收顺序：先检测 OpenAPI 和登录；再用管理员账号测试用户/设备接口；用医生账号验证授权设备可见、未授权设备返回 404；最后用测试数据验证 claim 冲突、报告 revision、DICOMweb 内容类型和导入导出。检测中心会真实调用 API，写操作可能修改数据，应在测试环境使用专用账号和数据。

## 17. 外部集成建议

- 管理员 UI、医生业务窗口与 Viewer 使用相同用户 JWT，但各自只调用所需 API；Viewer 打开由 clinical-context 提供的 Study/Series，再通过 DICOMweb 取图。
- 对 `401` 尝试一次 refresh；refresh 失败则要求重新登录。不要对 `403`、`404` 自动换管理员凭证重试。
- 对 `409` 重新获取最新 revision，并让用户确认合并结果。
- 不在浏览器 LocalStorage、日志、错误上报或 URL 中长期暴露刷新令牌和 API Key；具体令牌存储方案应结合部署安全模型决定。
- 服务账号执行导入、导出、路由或生命周期操作时，使用独立账号和最小 Scope。
- 所有病人、报告、影像导出和生命周期操作应进入合规审计；外部系统也应记录操作者、请求 ID、时间和业务原因，但不得记录影像正文或密码。
- DICOM UID、病人 ID 和 AE Title 不应自行改写大小写或转成数字。
- 网络重试只用于明确幂等的读取，或已提供 `idempotency_key`/可确认状态的任务。不要无条件重放签发、修订、路由发送和删除类请求。

## 18. 快速联调示例

```bash
# 1. 登录
curl -sS 'https://pacs.example.com/api/v1/auth/login' \
  -H 'Content-Type: application/json' \
  -d '{"username":"doctor.a","password":"your-password"}'

# 2. 获取今日待诊列表（替换 TOKEN 和日期）
curl -sS 'https://pacs.example.com/api/v1/worklist?date=2026-08-09' \
  -H 'Authorization: Bearer TOKEN'

# 3. QIDO 查询可见 Study
curl -sS 'https://pacs.example.com/dicomweb/studies' \
  -H 'Authorization: Bearer TOKEN' \
  -H 'Accept: application/dicom+json'

# 4. 检查服务账号身份
curl -sS 'https://pacs.example.com/api/v1/service-auth/whoami' \
  -H 'Authorization: Bearer pacs_sk_xxx'
```

部署地址、端口、TLS CA、初始管理员账号及上传体积限制属于部署配置，不由 API 契约固定。联调时以目标环境配置和 `/api/v1/openapi.json` 返回为准。
