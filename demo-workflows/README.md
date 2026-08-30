# AETHERIS 全工作流演示截图（v1.0.0）

由仓库自带 Playwright 视觉验收脚本生成（2026-08-30），共 71 张，全部通过脚本内断言（无 pageerror、关键 UI 元素齐全）。
数据为脚本内建的验收夹具（合成数据），无需真实 Service/数据库。

## 演示顺序建议

### 1. 登录
`main/login-desktop.png`、`main/login-mobile.png`、`password-reset/forgot-password-request.png`、`password-reset/password-reset-submitted.png`

### 2. 检查申请（技师/医生发起）
`exam-workload/01…06`（队列入口 → 必填校验 → 新建申请 → 待执行 → 编辑 → 状态筛选）
`exam-workload/07-bind-study-candidate.png`、`08-bound-request-executed.png`（申请与影像检查绑定）
`exam-requests/`（技师新建申请、已有检查直接开申请、绑定）

### 3. 患者工作列表
`queue/queue-page-desktop.png`（筛选/排序/报告状态徽标/申请单入口）
`queue/queue-page-filtered.png`、`queue-page-empty.png`、`queue-page-mobile.png`、`queue-opened-study.png`

### 4. 诊断阅片
`main/toolbar-menu-desktop.png`（工具栏）、`mpr-toolbar-desktop.png`（GPU MPR）、
`volume-desktop.png`、`vr-toolbar-desktop.png`（体渲染）、`mask-ai-desktop.png`（AI 分割掩膜）

### 5. 影像质控（QC）
`qc/qc-queue-desktop.png`、`qc-queue-mobile.png`

### 6. 报告撰写与审核
`report/report-workspace.png`（报告工作台）、`report-window/report-window.png`（报告独立窗）
`report-review/standalone-author-report.png`（作者撰写）→
`standalone-reviewer-queue.png` → `standalone-reviewer-report.png`（审核人审阅）→
`standalone-returned-report.png`（退回修改）

### 7. 管理员工作台（独立窗口，13 个栏目）
`password-reset/admin-tab-*.png`：overview（运行概览）、devices（设备）、retrieval（外部 PACS）、
peers（观测对端）、routes（Router 目的地）、transform-tasks（转换任务）、router-monitor（路由监控）、
lifecycle（生命周期）、accounts（账号）、password-resets（密码重置审核）、grants（用户授权）、
workload（工作量）、settings（机构设置）
另有 `admin-workbench-final.png` / `admin-workbench-narrow.png`（窄屏）、机构设置系列
（`institution-review-enabled/disabled.png`、`institution-llm-configured.png`）

## 重新生成方式

```bash
cd apps/viewer
# 按组启动 dev server（mock 通过环境变量注入），再运行对应脚本：
VITE_QUEUE_ACCEPTANCE=1 npm run dev            # → test:visual:queue
VITE_PASSWORD_RESET_ACCEPTANCE=1 npm run dev   # → test:visual:password-reset
VITE_EXAM_REQUEST_ACCEPTANCE=1 npm run dev     # → test:visual:exam-requests / exam-request-workload
npm run dev                                    # → test:visual / test:visual:report / test:visual:qc
                                               #   node scripts/report-window-visual.mjs
                                               #   node scripts/report-review-acceptance.mjs
# 通用环境变量：VIEWER_URL（默认 5173）、VISUAL_OUTPUT_DIR（截图输出目录）
```
