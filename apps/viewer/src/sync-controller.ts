import {
  crossReferenceSegment,
  nearestParallelFrameIndex,
  type CrossReferenceSegment,
  type SeriesGeometryFrame,
} from './series-sync';
import type { FrameMetadata } from './types';

/**
 * 跨序列同步的纯逻辑层：把 series-sync 的几何函数接到 ViewerApp 的同步
 * 状态机上。不依赖 DOM、不发起帧请求，全部可单测。
 */

export interface SyncWindowLevel {
  center: number;
  width: number;
}

export interface SyncEligibility {
  eligible: boolean;
  reason: string | null;
}

export interface SyncMember {
  paneIndex: number;
  frames: FrameMetadata[];
}

export interface FrameSyncTarget {
  paneIndex: number;
  /** 目标帧号；null = 平面不平行或几何不可用，不传播该成员。 */
  frameIndex: number | null;
}

/** FrameMetadata → 几何接口适配：spacing.row_mm/col_mm 映射为行/列间距。 */
export function seriesGeometryFrame(frame: FrameMetadata): SeriesGeometryFrame {
  return {
    rows: frame.rows,
    cols: frame.cols,
    position: frame.position,
    orientation: frame.orientation,
    rowSpacingMm: frame.spacing.row_mm,
    colSpacingMm: frame.spacing.col_mm,
  };
}

/** 一帧是否携带患者空间几何与像素间距（同步与定位线的前置条件）。 */
export function frameHasGeometry(frame: FrameMetadata): boolean {
  return (
    frame.position !== null
    && frame.orientation !== null
    && frame.spacing.row_mm != null
    && frame.spacing.col_mm != null
  );
}

/** 判定一个序列能否参与同步：全部帧带几何才参与，绝不猜测。 */
export function syncEligibility(frames: FrameMetadata[]): SyncEligibility {
  if (frames.length === 0) return { eligible: false, reason: '无帧' };
  if (!frames.every(frameHasGeometry)) return { eligible: false, reason: '缺几何' };
  return { eligible: true, reason: null };
}

/**
 * 为组内成员计算同步目标帧：源帧按患者空间最近切片映射到各成员序列。
 * 被排除的成员不返回；映射失败的成员返回 frameIndex: null。
 */
export function syncFrameTargets(
  source: FrameMetadata,
  members: SyncMember[],
  excludedPaneIndexes: ReadonlySet<number>,
): FrameSyncTarget[] {
  const targets: FrameSyncTarget[] = [];
  for (const member of members) {
    if (excludedPaneIndexes.has(member.paneIndex)) continue;
    const frameIndex = nearestParallelFrameIndex(
      seriesGeometryFrame(source),
      member.frames.map(seriesGeometryFrame),
    );
    targets.push({ paneIndex: member.paneIndex, frameIndex });
  }
  return targets;
}

/** 窗宽窗位是否一致（传播短路判断用）。 */
export function windowEquals(left: SyncWindowLevel, right: SyncWindowLevel): boolean {
  return left.center === right.center && left.width === right.width;
}

/**
 * 一扇已打开序列窗格的同步视图快照：app.ts 接线时把 pane 状态投影成纯数据，
 * 供下方传播决策函数消费（不依赖 DOM）。
 */
export interface SyncPaneSnapshot {
  paneIndex: number;
  currentFrame: number;
  frames: FrameMetadata[];
  window: SyncWindowLevel;
  excludedReason: string | null;
}

/** 翻层传播决策：让成员窗格跳到哪一帧（frameIndex 永远非 null，映射失败即跳过）。 */
export interface FrameSyncAction {
  paneIndex: number;
  frameIndex: number;
}

export interface FrameSyncContext {
  /** 「翻层联动」总开关。 */
  scrollEnabled: boolean;
  /** 重入守卫：传播进行中不再次传播。 */
  propagating: boolean;
  /** 电影放映期间不传播。 */
  cinePlaying: boolean;
}

/**
 * 翻层传播决策（纯函数）：总开关/重入/放映任一不满足、或源帧缺失/缺几何时
 * 不产生任何动作；否则对每个未排除成员按患者空间最近切片映射目标帧，
 * 同帧短路（不动作）、非平行或不可映射的成员跳过。
 */
export function frameSyncActions(
  source: FrameMetadata | null,
  members: SyncPaneSnapshot[],
  context: FrameSyncContext,
): FrameSyncAction[] {
  if (!context.scrollEnabled || context.propagating || context.cinePlaying) return [];
  if (!source || !frameHasGeometry(source)) return [];
  const actions: FrameSyncAction[] = [];
  for (const member of members) {
    if (member.excludedReason) continue;
    const frameIndex = nearestParallelFrameIndex(
      seriesGeometryFrame(source),
      member.frames.map(seriesGeometryFrame),
    );
    if (frameIndex == null || frameIndex === member.currentFrame) continue;
    actions.push({ paneIndex: member.paneIndex, frameIndex });
  }
  return actions;
}

/** 窗值广播决策：让成员窗格套用源窗值（值不同才动作）。 */
export interface WindowSyncAction {
  paneIndex: number;
  window: SyncWindowLevel;
}

export interface WindowSyncContext {
  /** 「窗位联动」总开关。 */
  windowEnabled: boolean;
  /** 重入守卫。 */
  propagating: boolean;
}

/**
 * 窗宽窗位广播决策（纯函数）：子开关关闭或重入中不动作；对每个未排除成员，
 * 窗值相同则短路，不同则透传源窗值（不做预设匹配）。
 */
export function windowSyncActions(
  sourceWindow: SyncWindowLevel,
  members: SyncPaneSnapshot[],
  context: WindowSyncContext,
): WindowSyncAction[] {
  if (!context.windowEnabled || context.propagating) return [];
  const actions: WindowSyncAction[] = [];
  for (const member of members) {
    if (member.excludedReason) continue;
    if (windowEquals(sourceWindow, member.window)) continue;
    actions.push({
      paneIndex: member.paneIndex,
      window: { center: sourceWindow.center, width: sourceWindow.width },
    });
  }
  return actions;
}

/** 一个可参与定位线绘制的其他序列窗格。 */
export interface LocalizerLineCandidate {
  paneIndex: number;
  frame: FrameMetadata;
}

/** 定位线接线结果：图像坐标线段 + 来源 pane 索引（颜色由 app.ts 按索引取色）。 */
export interface LocalizerLineSpec {
  paneIndex: number;
  segment: CrossReferenceSegment;
}

/**
 * 扫描定位线接线决策（纯函数）：目标帧缺几何或不参与时返回空；
 * 对每个候选窗格用 crossReferenceSegment 计算平面交线（平行平面返回 null，
 * 该成员跳过）。
 */
export function localizerLineCandidates(
  targetFrame: FrameMetadata | null,
  others: LocalizerLineCandidate[],
  context: { scrollEnabled: boolean },
): LocalizerLineSpec[] {
  if (!context.scrollEnabled) return [];
  if (!targetFrame || !frameHasGeometry(targetFrame)) return [];
  const specs: LocalizerLineSpec[] = [];
  for (const other of others) {
    if (!other.frame) continue;
    const segment = crossReferenceSegment(
      seriesGeometryFrame(other.frame),
      seriesGeometryFrame(targetFrame),
    );
    if (!segment) continue;
    specs.push({ paneIndex: other.paneIndex, segment });
  }
  return specs;
}
