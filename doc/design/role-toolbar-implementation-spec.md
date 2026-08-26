# AETHERIS Viewer 工具栏重设计 · 实现规格（给 Codex）

> 视觉参考：`doc/design/role-toolbar-redesign.html`（浏览器打开对照）
> 功能清单：`doc/design/role-toolbar-inventory.md`（角色权限矩阵）
> 目标文件：`apps/viewer/index.html`（#toolbar 段）、`apps/viewer/src/styles.css`

## 1. 任务概述

把 Viewer 顶部工具栏从「gap 8px 平铺一行」改为**分组结构 + 品牌 teal 视觉规范**。

**严格范围**：
- ✅ 只改 `index.html` 中 `<header id="toolbar">` 内部的 **DOM 结构（包裹分组）** 与 `styles.css` 中 **#toolbar 相关样式**
- ❌ 不改任何按钮的 `id`、`class`、`data-*` 属性、`title`、`aria-*`
- ❌ 不改 `src/app.ts` 及其它 TS（角色 hidden 逻辑、`data-requires-series` 禁用逻辑全部保持现状，由现有 JS 驱动）
- ❌ 不改画布、侧栏、面板、弹窗、菜单面板内容（`toolbar-menu-panel` 内的菜单项结构不动，只随分组跟随定位）

**为什么**：现有 JS 通过 `id` 找按钮、通过 `hidden`/`disabled`/`.active` 控制状态，DOM 属性必须原样保留，只允许**增加包裹层**（分组 div）和**调整布局 CSS**。

## 2. 品牌色板（全部来自现有 styles.css，禁止引入新色系）

| Token | 值 | 用途 |
|---|---|---|
| 工具栏底色 | `#202326` | #toolbar 背景（现状已有） |
| 下边框 | `#34383b` | #toolbar 底部边框（现状已有） |
| 品牌主色 | `#58b8c7` | logo 描边、分组角标 |
| 品牌亮色 | `#7fd6df` | 品牌字、hover 强调文字 |
| active 填充 | `#286c76` | 按钮 active/打开态背景 |
| active 边框 | `#64c3d0` | 按钮 active/打开态边框 |
| active 文字 | `#dff6fa` | 按钮 active/打开态图标色 |
| hover 底 | `#2d3136` | 按钮 hover 背景 |
| 图标默认 | `#b8c0c3` | 按钮默认图标色 |
| 禁用 | `opacity: .32` | 整体降透明（现状已有） |

> 现有 `.icon-button.active` 已是 `#64c3d0 / #286c76 / #dff6fa`，**直接沿用**，不要改动这一条。

## 3. 目标结构：6 个分组

在 `#toolbar` 内，用 `<div class="tgroup">` 包裹现有控件；组间以 `1px` 分隔线（`#34383b`）分隔。**组内元素顺序保持现状不变**（只加包裹层，不挪控件）。

| 组 | 组名 label | 包含的现有控件（按现有顺序） |
|---|---|---|
| 1 | 导航 | `.brand` + `.toolbar-divider` + `#queue-btn` + `#exam-request-btn` + `#qc-btn` + `#open-btn` |
| 2 | 显示模式 | `.view-mode-control`（2D/MPR/VR）+ `#mpr-source-control` + `#mpr-projection-control` + `#vr-controls` |
| 3 | 阅片工具 | `.primary-tool-control`（window/pan/crosshair） |
| 4 | 工具菜单 | `#measurement-menu-button` + `#annotation-menu-button` + `#mask-menu-button` + `.annotation-history-control`（undo/redo）+ `#view-menu-button` |
| 5 | 联动与预设 | `#sync-scroll-button` + `#sync-window-button` + `.preset-control`（select + save/rename/delete） |
| 6 | 状态与更多 | `.readouts` + `#current-user` + `#more-menu-button` |

**说明**：
- `.brand` 放组 1 内部，或保持 `#toolbar` 直接子元素 + 组 1 前加分隔线——二选一，推荐 `.brand` 独立于分组（组 1 用 `.toolbar-divider` 与 brand 分隔，与现状一致）
- `.readouts` / `#current-user` 是状态显示不是按钮，放组 6 并靠右（组 6 前可加 `margin-left: auto` 推到最右，用 `flex: 0 0 auto` 保证不挤压）
- `#report-panel-btn` 在现状里位于 sync 与 preset 之间——**保持它现有位置**（可并入组 5，或独立成组 5 与组 6 之间的孤例）。推荐并入组 5 末尾，label 命名「联动 · 报告 · 预设」

## 4. DOM 改动指引（index.html）

### 4.1 包裹分组

```html
<!-- 改动前 -->
<header id="toolbar">
  <div class="brand">…</div>
  <div class="toolbar-divider"></div>
  <button id="queue-btn" class="icon-button">…</button>
  …
</header>

<!-- 改动后（示例，仅结构示意；控件内部保持原样） -->
<header id="toolbar">
  <div class="brand">…</div>
  <div class="toolbar-divider"></div>
  <div class="tgroup">
    <button id="queue-btn" class="icon-button">…</button>
    <button id="exam-request-btn" class="icon-button" hidden>…</button>
    <button id="qc-btn" class="icon-button" hidden>…</button>
    <button id="open-btn" class="command-button">…</button>
  </div>
  <div class="tgroup">…显示模式…</div>
  …
</header>
```

### 4.2 硬性约束（逐条检查）

1. **所有 `id` 保持不变**（app.ts 用 `requiredElement('xxx')` 查找）
2. **所有 `hidden` 属性保持原位**（app.ts 用 `.hidden = …` 做角色门禁；hidden 按钮隐藏时其所在分组显示空组 → 用下方 §5.3 的 CSS 隐藏空组）
3. `data-requires-series`、`data-tool`、`data-toolbar-menu-button`、`data-menu-active-selector`、`data-mpr-tool` 等属性原样保留
4. `toolbar-menu-panel`（下拉菜单内容）**不要移动**——它们当前是 `#toolbar` 的子元素，保持即可；样式上 `position: absolute` 已相对 toolbar 定位，不受分组包裹影响
5. 菜单触发按钮（`data-toolbar-menu-button`）与对应 panel 的相对定位关系不变（panel 仍相对 `#toolbar` 定位）

## 5. CSS 改动指引（styles.css）

新增样式集中在 `#toolbar` 相关段落，**选择器全部带 `#toolbar` 作用域**，防止影响其它区域（admin-console、qc-window 等有自己的工具栏）。

### 5.1 分组与分隔线

```css
#toolbar .tgroup {
  display: flex;
  align-items: center;
  gap: 3px;              /* 组内间距 */
  padding: 0 7px;         /* 组左右内边距 */
  flex: 0 0 auto;
  position: relative;
}
#toolbar .tgroup + .tgroup {
  border-left: 1px solid #34383b;  /* 组间 1px 分隔线 */
}
/* 第 6 组（状态与更多）推到最右 */
#toolbar .tgroup:last-child {
  margin-left: auto;
}
/* 隐藏空组（组内所有控件都被角色 hidden 后不占位） */
#toolbar .tgroup:empty { display: none; }
```

> 注意：`#exam-request-btn` / `#qc-btn` 用 `hidden` 隐藏时，组 1 内只剩 queue + open，不会出现空组问题；若未来某组全部 hidden，`:empty` 兜底。更稳妥的兜底：用 `:has()`（现代浏览器均支持）：
> `#toolbar .tgroup:has(> :not([hidden])) { … }`——但 v1 不需要，`:empty` 即可，因为组内控件不会被全部隐藏。

### 5.2 按钮状态统一（补充规范，不覆盖现有规则）

- 默认图标色 `#b8c0c3`、`stroke-width 1.8`（现状已有 `button svg { stroke-width: 1.8 }`）
- hover：背景 `#2d3136`（若现状 `.icon-button:hover` 无背景，补一条 `#toolbar .icon-button:hover { background: #2d3136; color: #e7e9eb; }`）
- active/打开态：**沿用现有** `.icon-button.active` 与 `.toolbar-menu-trigger.active` 规则
- 禁用：沿用现有 `disabled` 相关规则（`data-requires-series` 逻辑由 JS 设 disabled，CSS 无需新增）

### 5.3 分组名标签（可选，低优先级）

设计稿里 hover 顶栏时显示分组名（`#toolbar:hover .g-label { opacity: 1 }`）。实现建议：
- 在每个 `.tgroup` 内加 `<span class="g-label">导航</span>`（`position: absolute; top: -14px`，不占布局）
- 若不想加 DOM，跳过此特性不影响验收（v1 可不做）

## 6. 角色门禁（保持现状，勿动）

| 控件 | 现状行为（app.ts） | 本次是否改动 |
|---|---|---|
| `#exam-request-btn` | `hidden = !(admin\|technician)` | ❌ 不动 |
| `#qc-btn` | `hidden = !(admin\|technician)` | ❌ 不动 |
| `admin-console-btn` | `hidden = role !== 'admin'` | ❌ 不动（在 more 菜单内） |
| `#report-panel-btn` | 所有角色可见，内部按权限分层 | ❌ 不动 |
| `data-requires-series` | 未打开序列时 disabled | ❌ 不动 |

> 设计稿中的「无权限按钮置灰 + 琥珀提示」是**可选增强**，v1 不做（需要改 JS 与 DOM 属性，风险高）。如需，另开任务。

## 7. 验收清单

对照 `role-toolbar-redesign.html` 逐条核对：

- [ ] 工具栏内所有控件按 6 组分好，组间 1px `#34383b` 分隔线
- [ ] 组内控件顺序与改动前完全一致；所有 id/data 属性原样
- [ ] `.readouts` 与 `#current-user` 显示在工具栏最右侧
- [ ] active 按钮（window / sync×2）仍是 teal `#286c76` 填充 + `#64c3d0` 边框
- [ ] 未打开序列时 `data-requires-series` 控件照常禁用（对比改动前后行为一致）
- [ ] 以技师账号登录：`#exam-request-btn`/`#qc-btn` 照常隐藏，其余正常
- [ ] 菜单面板（测量/标注/Mask/视图/更多）打开位置与点击行为与改动前一致
- [ ] 工具栏在窄窗口下仍可横向滚动（`overflow-x: auto` 保留）
- [ ] 页面其余区域（画布、侧栏、弹窗）视觉零变化

## 8. 验证命令

```bash
cd apps/viewer
npm run build          # 类型检查 + 构建通过
npm test               # 现有测试全绿
```

手工验证：`npm run dev` 后开 http://localhost:5173，登录任意角色，按 §7 清单逐条过。
