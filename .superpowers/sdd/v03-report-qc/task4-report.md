# Task4 报告 — B1 跨序列同步 + 扫描定位线接线

- 状态：**DONE**
- 工作树：`.superpowers/sdd/v03-report-qc/wt-b1`（独立 git 克隆，HEAD 基线 `256dd35`）
- 日期：2026-08-17

## 一、关键发现：接线在基线 HEAD 已完成

任务前提「series-sync 已有实现与单测但**未接入 UI**」在本克隆的基线 HEAD（`256dd35`）
**已不成立**：提交 `1a056fa feat(viewer): cross-series scroll/window sync with localizer lines`
（2026-08-16）已把全部 UI 接线落地并合入 main。逐项核实：

| 任务要求 | 现状（HEAD） |
| --- | --- |
| 多窗格工具栏「跨序列同步」开关 | ✅ `index.html` 两个开关：`#sync-scroll-button`（翻层联动）、`#sync-window-button`（窗位联动），默认开；`bindSyncControls` 绑定点击切换 |
| 翻层同步（患者空间最近切片映射） | ✅ `propagateFrameSync` → `syncFrameTargets` / `nearestParallelFrameIndex`，含 `syncPropagating` 重入守卫、同帧短路、放映期间不传播 |
| 窗宽窗位同步（可独立开关） | ✅ `propagateWindowSync` → `windowEquals` 短路，数值透传（不做预设匹配） |
| 扫描定位线接线 | ✅ `crossReferenceLinesFor` → `crossReferenceSegment`，renderer 叠加按序列着色虚线，随「翻层联动」总开关 |
| 缺几何排除 + 角标提示 | ✅ `refreshSyncBadges`（缺几何/无帧/手动退出），pane 角标可点击切换手动退出（`syncManualExcluded`） |

设计文档 `docs/superpowers/specs/2026-08-16-cross-series-sync-design.md` 的 §4 架构、§7 验收
与实现一一对应。**定位线不存在"缺失部分"**——它与同步共用 `crossReferenceSegment` 原语，
已完整接线（与任务前提相反）。

## 二、本次交付：UI 接线决策补测试（任务第 3 条）

基线 80 测试全绿，但**接线决策逻辑全部内联在 app.ts 的方法里**（DOM 耦合、无 jsdom，
无法按既有 vitest 纯单测模式覆盖）——这正是任务要求补的测试缺口。按最小改动 + 设计文档
§4.1「sync-controller 为纯逻辑层、app.ts 只做薄接线」的架构，把决策下沉为纯函数：

- **`sync-controller.ts` 新增**（仅编排既有原语，零新发明）：
  - `frameSyncActions(source, members, context)` — 翻层传播决策：总开关/重入/放映守卫、最近切片映射、同帧短路、排除成员跳过
  - `windowSyncActions(sourceWindow, members, context)` — 窗值广播决策：子开关/重入守卫、`windowEquals` 短路、排除跳过
  - `localizerLineCandidates(targetFrame, others, context)` — 定位线接线决策：目标几何资格、平行平面/缺失帧跳过
  - 新类型 `SyncPaneSnapshot` / `FrameSyncAction` / `WindowSyncAction` / `LocalizerLineSpec`
- **`app.ts` 重构为薄接线**（行为完全等价，已逐项比对）：
  - `propagateFrameSync` / `propagateWindowSync` / `crossReferenceLinesFor` 改为投影 pane 状态（新增 `paneSyncSnapshot`）→ 调纯函数 → 仅执行动作（`loadFrameForPane` / `refreshLutForPane` / 屏幕坐标 + 取色）
  - 旧守卫（`filledPaneCount < 2` 等）被纯函数语义吸收，无行为差异；imports 清理（`crossReferenceSegment`、`syncFrameTargets`、`windowEquals`、`SyncWindowLevel`、`frameHasGeometry`、`seriesGeometryFrame` 移出 app.ts）
- **新增 `sync-wiring.test.ts`**（16 项，沿用 vitest 纯单测模式）：守卫×6（总开关/重入/放映/源缺失/缺几何/无成员）、映射+短路+排除、非平行跳过、窗值广播/短路/排除、定位线（垂直投影坐标断言、平行跳过、缺失帧跳过、开关关闭）

`syncFrameTargets` / `seriesGeometryFrame` / `windowEquals` 等原有导出保留（被 `sync-controller.test.ts`
与自身文档覆盖，属原语层公共 API，不删）。

## 三、提交列表

- `9544a10` feat(viewer): 跨序列同步 UI 接线决策抽为纯函数并补接线测试
  （3 files: `apps/viewer/src/sync-controller.ts`、`apps/viewer/src/app.ts`、`apps/viewer/src/sync-wiring.test.ts`；+397/-57）

## 四、测试与质量门禁

- `cd apps/viewer && npm test`：**17 文件 / 96 测试全绿**（基线 80 + 新增 16）
- `npx tsc --noEmit`：通过（exit 0；项目 tsconfig strict + noUnusedLocals，imports 已清理）
- `npm run build`（tsc + vite build）：通过（chunk-size 警告为既有问题，非本次引入）
- 文件域合规：仅改 `apps/viewer/src/` 下 3 个文件；crates/、report-window.ts、api.ts、types.ts、index.html、migrations/ 均未触碰

## 五、Concerns

1. **定位线无缺失项**：任务前提「定位线可能未接 UI」与仓库现状不符，已核实完整接线，无需新发明几何计算。
2. **任务前提过期**：B1 UI 接线在 `1a056fa`（8-16）已完成并合入 main，本任务实际缺口仅为「接线测试」；歧义裁决（以现有代码能力为准、最小改动、不超原语）已按此执行并记入本报告。
3. **并行任务隔离**：病人列表筛选条区域（app.ts 其他区段）未触碰；本改动集中在 `propagateFrameSync`/`propagateWindowSync`/`crossReferenceLinesFor`/imports，若需合并冲突应可最小化解。
4. **非目标确认**：缩放/平移同步、MPR/VR 窗格参与同步、缺几何等比帧号降级——设计文档 §3 明确本轮不做，未实现。
5. **环境备注**：本机 `~/.npm` 权限异常，`npm install` 需 `--cache` 指向本地目录；`.npm-cache` 已删除不提交，`dist/` 在 .gitignore 内。
