# 角色功能与工具栏按钮清单（可留档）

> 用途：为「按身份重设计工具栏」提供事实基础。本文只列当前**功能/按钮现状与角色归属**，不含设计建议。
> 范围：`apps/viewer` 主工具栏及其菜单/面板，以及由工具栏按钮弹出的相关工作窗口与后端权限。主视角为 Viewer 顶栏按钮。
> 日期：2026-08-25。权限矩阵来源：`crates/pacs-auth/src/model.rs` `Role::can`；前端门禁来源：`apps/viewer/src/app.ts` / `report-window.ts` / `admin-console.ts`。

---

## 1. 角色定义

`admin` / `radiologist` / `technician` / `viewer`，共 4 类。权限集中在 `Role::can(Permission)`，不在各接口散落。

### 权限参考矩阵

| 权限 | admin | radiologist | technician | viewer |
|------|:---:|:---:|:---:|:---:|
| view_images 查看影像 | ✓ | ✓ | ✓ | ✓ |
| write_report 写报告 | ✓ | ✓ | ✗ | ✗ |
| review_report 审核报告（需显式授权） | ✗* | 需授权 | ✗ | ✗ |
| view_abnormal_studies 查看异常/未质控研究 | ✓ | 需授权 | ✓ | ✗ |
| upload_images 上传影像 | ✓ | ✗ | ✓ | ✗ |
| edit_dicom_tags 改 DICOM 标签 | ✓ | ✗ | ✓ | ✗ |
| view_dicom_revisions 查看修订历史 | ✓ | ✓ | ✓ | ✗ |
| manage_users / view_audit_log / delete_images | ✓ | ✗ | ✗ | ✗ |

> *`review_report` 连 admin 都不自动拥有（临床签名权限），需在账号管理中单独勾选。

### 关键访问模型（后端）

- **能「打开/查看」远程序列** = `can_access_series`：
  - admin：直接放行；
  - 非 admin：所看序列 `source_status='trusted'` **且** 其 source_device 有 `user_device_grants` 授权给该用户。
- **能「诊断写作/审核报告」** = `can_diagnose_study` / `can_diagnose_report`：明确要求 `role=radiologist`、设备授权、trusted、无 QC 拦截，且 admin 被显式拒绝。
- 自本轮修复后，**标注 / 分割（Mask）的新建、更新、删除** 已从「诊断准入」放宽为「序列查看权」（`can_access_series`），即只要能查看到该序列即可使用。

---

## 2. 共享工具（任何能打开序列的角色都可用）

这些按钮/工具一律只受「是否已打开（远程）序列」控制（HTML 上的 `data-requires-series`），**不按角色区分**。

### 2.1 顶层栏：通用

| 按钮 | 功能 | 备注 |
|------|------|------|
| `queue-btn` 工作队列 | 打开「当前患者的检查与序列」侧栏 | 已登录即可用 |
| `open-btn` 打开本地 DICOM | 仅本机阅片，不上传服务器 | 与空状态 `empty-open-btn` 等价 |
| `logout-btn` 退出登录 | 退出当前账号 | 在「更多」菜单内 |

### 2.2 显示模式与重建

| 控件 | 功能 | 备注 |
|------|------|------|
| `view-mode` = 2d | 二维阅片 | |
| `view-mode` = mpr | 多平面重建（需序列） | |
| `view-mode` = vr | GPU 体渲染（需序列） | |
| `mpr-source-select` | 选择 MPR 数据源 | MPR 下显示 |
| `mpr-projection`: slice / mip / minip | 单层重建 / 最大密度投影 / 最小密度投影 | MPR 下显示 |
| `mpr-slab-thickness` | MPR Slab 厚度（毫米） | MPR 下显示 |
| `vr-preset` | 传递函数预设 | VR 下显示 |
| `vr-quality` | 采样质量 | VR 下显示 |

### 2.3 基础阅片工具

| 工具 | 功能 |
|------|------|
| `window` 窗宽窗位 | 调节窗宽/窗位 |
| `pan` 平移 | 平移图像 |
| `crosshair` 十字定位 | MPR 多平面十字联动定位 |

### 2.4 测量工具（`测量` 菜单）

| 工具 | 功能 |
|------|------|
| `length` 距离测量 | 两点测距 |
| `angle` 角度测量 | 三点角度 |
| `point_probe` 数值探针 | 读取像素 CT 值/数值 |
| `ellipse_roi` 椭圆 ROI | 椭圆区域，出均值/SD/最小/最大/面积 |
| `rectangle_roi` 矩形 ROI | 矩形区域统计 |

### 2.5 标注工具与管理（`标注` 菜单）

| 控件 | 功能 |
|------|------|
| `arrow` 箭头标注 | 箭头/方向标注 |
| `toggle-annotations` 显示/隐藏标注 | 快捷键 V |
| `retry-annotation-sync` 重试同步 | 重试失败的标注自动同步 |
| `clear-current-annotations` 清除当前图像 | 清空当前帧标注 |
| `clear-all-annotations` 清除整个序列 | 清空整个序列标注（危险项） |
| `undo-annotation` / `redo-annotation` | 撤销 / 重做标注（Ctrl/Cmd+Z / +Shift+Z） |

### 2.6 Mask 分割面板（`Mask` 菜单）

| 控件 | 功能 | 备注 |
|------|------|------|
| `mask-segment-select` | 选择 Mask Segment | 多窗格/VR 下面板禁用 |
| `mask-segment-delete` | 删除当前分割 | |
| `mask_brush` 画笔 / `mask_eraser` 橡皮 | 涂画 / 擦除 Mask 体素 | |
| `ai-model-select` | 选择本地 AI 分割模型 | |
| `ai-plugins-refresh` 刷新 AI 插件 | 重新加载本地插件 | |
| `ai-segment-run` 运行 AI 分割 | 对当前序列跑 AI 分割 | |
| `mask-tag-input` / `mask-tag-save` | 编辑 / 保存当前 Mask Tag | |
| `mask-tag-filter` | 按 Tag 查询 Mask | |
| `mask-brush-size` | 球形画笔半径（毫米） | |
| `mask-opacity` | Mask 透明度 | |

### 2.7 视图调整（`视图` 菜单）

| 控件 | 功能 |
|------|------|
| `invert-btn` 反色 | 快捷键 I |
| `flip-horizontal-btn` 水平翻转 | |
| `flip-vertical-btn` 垂直翻转 | |
| `rotate-left-btn` 左转 90° | |
| `rotate-right-btn` 右转 90° | |
| `reset-btn` 重置视图 | |

### 2.8 多窗格联动

| 控件 | 功能 |
|------|------|
| `sync-scroll-button` 翻层联动 | 多窗格按患者空间同步翻层 |
| `sync-window-button` 窗位联动 | 多窗格同步窗宽窗位 |

### 2.9 报告面板（可见性全角色）

| 控件 | 功能 | 角色限制 |
|------|------|---------|
| `report-panel-btn` 诊断报告 | 打开结构化报告面板 | 需要远程序列；**不按角色隐藏**。内部再分层（见 §4.1） |

### 2.10 窗预设

| 控件 | 功能 |
|------|------|
| `preset-select` | 选择窗预设（系统/个人） |
| `window-preset-save` 保存 | 保存当前窗预设 |
| `window-preset-rename` 重命名 | 重命名个人窗预设 |
| `window-preset-delete` 删除 | 删除个人窗预设 |

### 2.11 `更多` 菜单中的共享项

| 控件 | 功能 |
|------|------|
| `ai-plugins-manage-btn` 增加 AI 插件 | 注册/管理本地 AI 插件（不按角色区分） |

---

## 3. 按角色区分的工具（前端门禁）

| 控件 | 功能 | 可用角色 | 依据 |
|------|------|---------|------|
| `admin-console-btn` 管理控制台 | 进入管理员工作台（15 个工作区） | **仅 admin** | `role !== 'admin'` 隐藏 |
| `exam-request-btn` 检查申请单 | 打开检查申请单工作台 | **admin / technician** | `canManageExamRequests` |
| `qc-btn` 影像质控工作台 | 打开影像质控工作台 | **admin / technician** | `matchesQcRole` |
| `revision-history-btn` 修订历史 | 查看当前实例 DICOM 修订历史 | **admin / technician / radiologist** | `canViewDicomRevisions`（且需远程序列） |
| DICOM 标签编辑 / 版本回滚 | 队列中改标签、transform 任务、修订历史回滚 | **admin / technician** | `canEditDicomTags` |
| 报告「新建/书写/提交」 | 报告面板内 | **仅 radiologist** | `report-window.writable()` |
| 报告「审核/签发」 | 报告面板内 | **admin / radiologist**（仍须 review_report 授权） | `report-window.reviewRole` |

### 3.1 管理控制台工作区（仅 admin）

| 工作区 | 功能 |
|--------|------|
| overview 运行概览 | 关键状态、待办、管理入口 |
| devices 设备管理 | 入站身份、准入状态、检索源基础信息 |
| retrieval 外部 PACS | 查询、拉取、后台任务进度 |
| peers 观测对端 | 从实际入站连接采纳设备身份 |
| routes Router 目的地 | 出站目标配置、设备关联、健康检查 |
| transform-tasks 转换任务 | DICOM 标签修订与版本回滚流水 |
| router-monitor Router 运行监控 | 在线拓扑、节点健康、接入申请 |
| lifecycle 生命周期管理 | 存储层级、自动策略、治理审计 |
| accounts 账号管理 | 机构账号、角色、临床权限 |
| password-resets 密码重置审核 | 审核用户自助申请 |
| grants 用户授权 | 按设备范围控制影像访问边界 |
| sources 来源异常复核 | 处理历史未归属/来源冲突序列 |
| workload 工作量 | 按人员与日期汇总临床工作 |
| settings 机构设置 | 管理机构级运行策略 |
| report-templates 报告模板 | 来源、版本、发布状态；发布前必须科室审核 |

---

## 4. 分层/特殊说明

### 4.1 报告面板：可见 vs 可操作

`report-panel-btn` 对**所有**远程序列用户可见，内部按角色/授权再细分：
- 新建/书写/提交：仅 radiologist（`writable()`）。
- 审核/签发：admin 或 radiologist，且需被授予 `review_report`；未授权时入口显示但置灰并提示原因。
- 查看已签发报告与版本：任何能打开面板的用户。

### 4.2 viewer 角色的实际可及性

`viewer` 仅 `view_images`。非 admin 打开远程序列还需 `user_device_grants` 授权；若无任何设备授权，`viewer` 事实上连远程影像都打不开，工具栏几乎不可用。

### 4.3 标注 / 分割在本轮后的准入

- 标注（长度/角度/探针/ROI/箭头）与分割（Mask）的新建、更新、删除，后端已从「诊断准入」放宽为「序列查看权」。
- 因此前端并未对这些工具做角色隐藏；能访问序列的 admin / radiologist / technician（乃至被授权的 viewer）都能看到并使用。

### 4.4 仍保留「诊断准入」、不在阅览工具栏范畴的功能

- 报告新建 / 提交 / 审核 / 签发：`can_diagnose_study` / `can_diagnose_report`，明确 radiologist 专用。
- 这些属于诊断写作，不随「查看权」放宽。

---

## 5. 相关窗口（由工具栏按钮弹出，非顶栏控件）

| 窗口 | 入口按钮 | 功能概述 | 角色 |
|------|---------|---------|------|
| 工作队列 / 检查与序列侧栏 | `queue-btn` | 患者检索、检查与序列列表、打开序列 | 所有已登录 |
| 影像质控工作台 | `qc-btn` | 质控通过/失败/转人工/要求补传等状态流转 | admin / technician |
| 检查申请单工作台 | `exam-request-btn` | 检查申请单的创建/查看 | admin / technician |
| 诊断报告面板 | `report-panel-btn` | 结构化撰写、签发与修订 | 见 §4.1 |
| 管理控制台 | `admin-console-btn` | 15 个工作区（见 §3.1） | 仅 admin |
