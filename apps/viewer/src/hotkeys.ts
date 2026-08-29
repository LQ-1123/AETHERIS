export type HotkeyPlatform = 'windows' | 'macos';

export interface HotkeyAction {
  id: string;
  category: string;
  label: string;
  description: string;
  windows: string | null;
  macos: string | null;
  available?: boolean;
  dangerous?: boolean;
}

/** Canonical shortcut strings use Ctrl/Alt/Shift/Meta plus KeyboardEvent.key names. */
export const HOTKEY_ACTIONS: readonly HotkeyAction[] = [
  { id: 'open-dicom', category: '阅片与导航', label: '打开本地 DICOM', description: '选择本地 DICOM 文件', windows: 'Ctrl+O', macos: 'Meta+O' },
  { id: 'previous-frame', category: '阅片与导航', label: '上一帧/上一层', description: '切换到上一帧或 MPR 上一层', windows: 'ArrowLeft', macos: 'ArrowLeft' },
  { id: 'next-frame', category: '阅片与导航', label: '下一帧/下一层', description: '切换到下一帧或 MPR 下一层', windows: 'ArrowRight', macos: 'ArrowRight' },
  { id: 'first-frame', category: '阅片与导航', label: '第一帧', description: '跳转到第一帧', windows: 'Home', macos: 'Home' },
  { id: 'last-frame', category: '阅片与导航', label: '最后一帧', description: '跳转到最后一帧', windows: 'End', macos: 'End' },
  { id: 'cine-toggle', category: '阅片与导航', label: '播放/暂停 Cine', description: '播放或暂停序列', windows: 'Space', macos: 'Space' },
  { id: 'cine-slower', category: '阅片与导航', label: 'Cine 减速', description: '降低 Cine 播放速度', windows: '[', macos: '[' },
  { id: 'cine-faster', category: '阅片与导航', label: 'Cine 加速', description: '提高 Cine 播放速度', windows: ']', macos: ']' },
  { id: 'zoom-in', category: '阅片与导航', label: '放大', description: '放大当前视图', windows: '+', macos: '+' },
  { id: 'zoom-out', category: '阅片与导航', label: '缩小', description: '缩小当前视图', windows: '-', macos: '-' },
  { id: 'reset-view', category: '阅片与导航', label: '重置当前视图', description: '恢复默认缩放、平移和旋转', windows: '0', macos: '0' },
  { id: 'fit-window', category: '阅片与导航', label: '按窗口大小适配图像', description: '将图像适配当前窗格', windows: 'Ctrl+4', macos: 'Meta+4' },
  { id: 'one-to-one', category: '阅片与导航', label: '按图像大小 1:1 显示', description: '一个图像像素对应一个 CSS 像素', windows: 'Ctrl+5', macos: 'Meta+5' },
  { id: 'open-hotkeys', category: '阅片与导航', label: '打开快捷键设置', description: '打开快捷键设置面板', windows: 'Ctrl+,', macos: 'Meta+,' },
  { id: 'window', category: '工具和显示', label: '窗宽窗位', description: '切换窗宽窗位工具', windows: 'W', macos: 'W' },
  { id: 'pan', category: '工具和显示', label: '平移', description: '切换平移工具', windows: 'H', macos: 'H' },
  { id: 'crosshair', category: '工具和显示', label: '十字定位工具', description: '切换十字定位工具', windows: 'C', macos: 'C' },
  { id: 'mode-2d', category: '工具和显示', label: '二维阅片', description: '切换到二维模式', windows: 'Alt+1', macos: 'Alt+1' },
  { id: 'mode-mpr', category: '工具和显示', label: 'MPR', description: '切换到多平面重建模式', windows: 'Alt+2', macos: 'Alt+2' },
  { id: 'mode-vr', category: '工具和显示', label: 'GPU 体渲染', description: '切换到体渲染模式', windows: 'Alt+3', macos: 'Alt+3' },
  { id: 'invert', category: '工具和显示', label: '反色', description: '切换反色显示', windows: 'I', macos: 'I' },
  { id: 'smooth-scaling', category: '工具和显示', label: '平滑缩放', description: '切换 Canvas 平滑缩放算法', windows: 'Ctrl+9', macos: 'Meta+9' },
  { id: 'flip-horizontal', category: '工具和显示', label: '水平翻转', description: '水平翻转当前视图', windows: null, macos: null },
  { id: 'flip-vertical', category: '工具和显示', label: '垂直翻转', description: '垂直翻转当前视图', windows: null, macos: null },
  { id: 'rotate-left', category: '工具和显示', label: '向左旋转 90°', description: '逆时针旋转当前视图', windows: null, macos: null },
  { id: 'rotate-right', category: '工具和显示', label: '向右旋转 90°', description: '顺时针旋转当前视图', windows: null, macos: null },
  { id: 'mpr-slice', category: '工具和显示', label: 'MPR Slice 投影', description: '选择 MPR Slice 投影', windows: null, macos: null },
  { id: 'mpr-mip', category: '工具和显示', label: 'MPR MIP 投影', description: '选择 MIP 投影', windows: null, macos: null },
  { id: 'mpr-minip', category: '工具和显示', label: 'MPR MinIP 投影', description: '选择 MinIP 投影', windows: null, macos: null },
  { id: 'vr-preset', category: '工具和显示', label: 'VR 传递函数', description: '选择 VR 传递函数预设', windows: null, macos: null },
  { id: 'vr-quality', category: '工具和显示', label: 'VR 渲染质量', description: '选择 VR 渲染质量', windows: null, macos: null },
  { id: 'length', category: '标注和 Mask', label: '长度测量', description: '创建长度测量', windows: 'L', macos: 'L' },
  { id: 'angle', category: '标注和 Mask', label: '角度测量', description: '创建角度测量', windows: 'A', macos: 'A' },
  { id: 'arrow', category: '标注和 Mask', label: '箭头标注', description: '创建箭头标注', windows: 'Shift+A', macos: 'Shift+A' },
  { id: 'ellipse_roi', category: '标注和 Mask', label: '椭圆 ROI', description: '创建椭圆 ROI', windows: 'E', macos: 'E' },
  { id: 'rectangle_roi', category: '标注和 Mask', label: '矩形 ROI', description: '创建矩形 ROI', windows: 'R', macos: 'R' },
  { id: 'point_probe', category: '标注和 Mask', label: 'CT 点值探针', description: '创建 CT 点值探针', windows: 'T', macos: 'T' },
  { id: 'mask_brush', category: '标注和 Mask', label: 'Mask 画笔', description: '切换 Mask 画笔', windows: 'B', macos: 'B' },
  { id: 'mask_eraser', category: '标注和 Mask', label: 'Mask 橡皮', description: '切换 Mask 橡皮', windows: 'Shift+B', macos: 'Shift+B' },
  { id: 'toggle-annotations', category: '标注和 Mask', label: '显示/隐藏标注', description: '切换当前窗格标注可见性', windows: 'V', macos: 'V' },
  { id: 'toggle-annotations-menu', category: '联动和界面', label: '显示/隐藏标注（设置菜单）', description: '与 V 同义的显示开关', windows: 'Ctrl+2', macos: 'Meta+2' },
  { id: 'undo', category: '标注和 Mask', label: '撤销标注', description: '撤销上一次标注操作', windows: 'Ctrl+Z', macos: 'Meta+Z' },
  { id: 'redo', category: '标注和 Mask', label: '重做标注', description: '重做上一次标注操作', windows: 'Ctrl+Shift+Z', macos: 'Meta+Shift+Z' },
  { id: 'delete-selected', category: '标注和 Mask', label: '删除选中标注', description: '删除当前选中的标注', windows: 'Delete', macos: 'Delete' },
  { id: 'clear-current', category: '标注和 Mask', label: '清除当前图像全部标注', description: '清除当前窗格当前帧的全部标注', windows: 'Ctrl+Delete', macos: 'Meta+Delete', dangerous: true },
  { id: 'clear-series', category: '标注和 Mask', label: '清除当前序列全部标注', description: '清除整个序列的全部标注', windows: 'Ctrl+Shift+Delete', macos: 'Meta+Shift+Delete', dangerous: true },
  { id: 'continuous-annotation', category: '标注和 Mask', label: '连续标注开关', description: '切换连续绘制标注模式', windows: 'Ctrl+6', macos: 'Meta+6' },
  { id: 'localization-lines', category: '联动和界面', label: '显示/隐藏扫描定位线', description: '切换多窗格和 MPR 定位线', windows: 'Ctrl+1', macos: 'Meta+1' },
  { id: 'corner-info', category: '联动和界面', label: '显示/隐藏四角信息', description: '切换患者、模态、帧等角落信息', windows: 'Ctrl+3', macos: 'Meta+3' },
  { id: 'sync-position', category: '联动和界面', label: '按患者位置同步', description: '按患者空间位置联动窗格', windows: 'Ctrl+7', macos: 'Meta+7' },
  { id: 'sync-index', category: '联动和界面', label: '按帧索引同步', description: '按相同帧索引联动窗格', windows: 'Ctrl+8', macos: 'Meta+8' },
  { id: 'sync-window', category: '联动和界面', label: '窗位联动', description: '切换窗宽窗位联动', windows: null, macos: null },
  { id: 'pane-sync-membership', category: '联动和界面', label: '当前窗格加入/退出联动', description: '通过窗格角标控制联动成员', windows: null, macos: null },
  { id: 'capture-pane', category: '截图', label: '截取当前活动窗格', description: '保存当前窗格为 PNG', windows: 'P', macos: 'P' },
  { id: 'capture-select', category: '截图', label: '手工框选截图', description: '拖拽矩形后保存 PNG', windows: 'Ctrl+P', macos: 'Meta+P' },
  { id: 'capture-viewport', category: '截图', label: '截取整个显示区域', description: '保存整个 Viewer 影像区域为 PNG', windows: 'Alt+P', macos: 'Alt+P' },
  { id: 'open-worklist', category: '工作区和临床', label: '打开工作队列', description: '打开检查与序列工作队列', windows: null, macos: null },
  { id: 'open-exam-request', category: '工作区和临床', label: '打开检查申请单', description: '打开检查申请单窗口', windows: null, macos: null },
  { id: 'open-report', category: '工作区和临床', label: '打开报告窗口', description: '打开诊断报告窗口', windows: null, macos: null },
  { id: 'open-qc', category: '工作区和临床', label: '打开影像质控窗口', description: '打开影像质控窗口', windows: null, macos: null },
  { id: 'open-admin', category: '工作区和临床', label: '打开管理员工作台', description: '打开管理员工作台', windows: null, macos: null },
  { id: 'export-study', category: '工作区和临床', label: '导出检查/序列', description: '导出当前检查或序列', windows: null, macos: null },
  { id: 'revision-history', category: '工作区和临床', label: '打开修订历史', description: '查看当前实例修订历史', windows: null, macos: null },
  { id: 'logout', category: '工作区和临床', label: '退出登录', description: '退出当前账号', windows: null, macos: null },
] as const;

export function platformForUserAgent(userAgent = typeof navigator === 'undefined' ? '' : navigator.userAgent): HotkeyPlatform {
  return /Mac|iPhone|iPad|iPod/i.test(userAgent) ? 'macos' : 'windows';
}

export function eventHotkey(event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>): string {
  const parts: string[] = [];
  if (event.ctrlKey) parts.push('Ctrl');
  if (event.metaKey) parts.push('Meta');
  if (event.altKey) parts.push('Alt');
  if (event.shiftKey) parts.push('Shift');
  const key = event.key === ' ' ? 'Space' : event.key;
  parts.push(key.length === 1 ? key.toUpperCase() : key);
  return parts.join('+');
}

export function normalizeHotkey(value: string): string {
  const parts = value.split('+').map((part) => part.trim()).filter(Boolean);
  const aliases: Record<string, string> = { Cmd: 'Meta', Command: 'Meta', Del: 'Delete', Esc: 'Escape', Spacebar: 'Space' };
  const canonicalParts = parts.map((part) => aliases[part] ?? aliases[part[0]?.toUpperCase() + part.slice(1)] ?? part);
  const modifiers = ['Ctrl', 'Meta', 'Alt', 'Shift'];
  const found = modifiers.filter((modifier) => canonicalParts.some((part) => part.toLowerCase() === modifier.toLowerCase()));
  const key = canonicalParts.find((part) => !modifiers.some((modifier) => part.toLowerCase() === modifier.toLowerCase())) ?? '';
  const canonicalKey = key;
  return [...found, canonicalKey.length === 1 ? canonicalKey.toUpperCase() : canonicalKey].join('+');
}

export function displayHotkey(value: string | null | undefined, platform: HotkeyPlatform): string {
  if (!value) return '未设置';
  return normalizeHotkey(value)
    .split('+')
    .map((part) => platform === 'macos' ? ({ Meta: '⌘', Alt: '⌥', Shift: '⇧', Ctrl: '⌃' }[part] ?? part) : part)
    .join(platform === 'macos' ? '' : '+');
}

export function detectConflicts(bindings: Record<string, string | null>): Map<string, string[]> {
  const groups = new Map<string, string[]>();
  for (const [id, value] of Object.entries(bindings)) {
    if (!value) continue;
    const key = normalizeHotkey(value);
    groups.set(key, [...(groups.get(key) ?? []), id]);
  }
  return new Map([...groups].filter(([, ids]) => ids.length > 1));
}

export function isEditableTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.matches('input, select, textarea, [contenteditable="true"]') || Boolean(target.closest('dialog[open]')));
}
