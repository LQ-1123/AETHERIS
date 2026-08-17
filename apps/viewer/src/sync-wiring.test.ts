import { describe, expect, it } from 'vitest';
import {
  frameSyncActions,
  localizerLineCandidates,
  type SyncPaneSnapshot,
  windowSyncActions,
} from './sync-controller';
import type { FrameMetadata } from './types';

/**
 * UI 接线决策层的测试：app.ts 的 propagateFrameSync / propagateWindowSync /
 * crossReferenceLinesFor 把 pane 状态投影成纯数据后交给 sync-controller 决策，
 * 本文件覆盖这些决策（总开关/重入守卫/几何资格/短路/排除），沿用 vitest 纯单测模式。
 */

/** 构造测试用 FrameMetadata：轴向切片（normal = Z），行= X、列= Y。 */
function frame(
  z: number,
  overrides: Partial<FrameMetadata> = {},
): FrameMetadata {
  return {
    logical_index: 0,
    frame_key: `k-${z}-${overrides.position === null ? 'no-position' : 'ok'}`,
    sop_instance_uid: null,
    source_frame: 1,
    instance_number: 1,
    rows: 512,
    cols: 512,
    bits_allocated: 16,
    pixel_format: 'gray16',
    photometric_interpretation: 'MONOCHROME2',
    cine_rate_fps: null,
    quantitative: { unit: 'HU', suvbw_factor: null, suvbw_status: null },
    laterality: null,
    view_position: null,
    patient_orientation: [],
    position: [0, 0, z],
    orientation: [1, 0, 0, 0, 1, 0],
    window_presets: [],
    spacing: {
      confidence: 'calibrated',
      source: null,
      description: '',
      row_mm: 0.5,
      col_mm: 0.5,
      column_over_row: 1,
    },
    ...overrides,
  };
}

function member(
  paneIndex: number,
  frames: FrameMetadata[],
  overrides: Partial<SyncPaneSnapshot> = {},
): SyncPaneSnapshot {
  return {
    paneIndex,
    currentFrame: 0,
    frames,
    window: { center: 40, width: 400 },
    excludedReason: null,
    ...overrides,
  };
}

const stack = [frame(0), frame(10), frame(20)];
const enabled = { scrollEnabled: true, propagating: false, cinePlaying: false };

describe('frameSyncActions（翻层传播决策）', () => {
  it('总开关关闭时不产生任何动作', () => {
    expect(
      frameSyncActions(frame(10.4), [member(1, stack)], { ...enabled, scrollEnabled: false }),
    ).toEqual([]);
  });

  it('重入守卫：传播进行中不再次传播', () => {
    expect(
      frameSyncActions(frame(10.4), [member(1, stack)], { ...enabled, propagating: true }),
    ).toEqual([]);
  });

  it('电影放映期间不传播', () => {
    expect(
      frameSyncActions(frame(10.4), [member(1, stack)], { ...enabled, cinePlaying: true }),
    ).toEqual([]);
  });

  it('源帧缺失时不产生动作', () => {
    expect(frameSyncActions(null, [member(1, stack)], enabled)).toEqual([]);
  });

  it('源帧缺几何时不产生动作', () => {
    expect(
      frameSyncActions(frame(10, { position: null }), [member(1, stack)], enabled),
    ).toEqual([]);
  });

  it('无成员时不产生动作', () => {
    expect(frameSyncActions(frame(10.4), [], enabled)).toEqual([]);
  });

  it('按患者空间最近切片映射目标帧，同帧短路、排除成员跳过', () => {
    const actions = frameSyncActions(frame(10.4), [
      member(1, stack, { currentFrame: 0 }), // z=10 → 映射到 index 1
      member(2, stack, { currentFrame: 1 }), // 已是 index 1 → 同帧短路
      member(3, stack, { currentFrame: 0, excludedReason: '缺几何' }), // 被排除
    ], enabled);
    expect(actions).toEqual([{ paneIndex: 1, frameIndex: 1 }]);
  });

  it('非平行成员跳过（不传播该目标）', () => {
    const sagittal = frame(0, { orientation: [0, 1, 0, 0, 0, -1] });
    const actions = frameSyncActions(frame(10), [
      member(1, [sagittal], { currentFrame: 0 }),
    ], enabled);
    expect(actions).toEqual([]);
  });
});

describe('windowSyncActions（窗宽窗位广播决策）', () => {
  const sourceWindow = { center: 40, width: 400 };

  it('子开关关闭时不广播', () => {
    expect(
      windowSyncActions(sourceWindow, [member(1, stack)], {
        windowEnabled: false,
        propagating: false,
      }),
    ).toEqual([]);
  });

  it('重入守卫：传播进行中不广播', () => {
    expect(
      windowSyncActions(sourceWindow, [member(1, stack)], {
        windowEnabled: true,
        propagating: true,
      }),
    ).toEqual([]);
  });

  it('窗值不同则透传源窗值', () => {
    const actions = windowSyncActions(sourceWindow, [
      member(1, stack, { window: { center: 50, width: 400 } }),
      member(2, stack, { window: { center: 40, width: 300 } }),
    ], { windowEnabled: true, propagating: false });
    expect(actions).toEqual([
      { paneIndex: 1, window: { center: 40, width: 400 } },
      { paneIndex: 2, window: { center: 40, width: 400 } },
    ]);
  });

  it('窗值相同则短路，被排除成员跳过', () => {
    const actions = windowSyncActions(sourceWindow, [
      member(1, stack, { window: { center: 40, width: 400 } }), // 相同 → 无动作
      member(2, stack, { window: { center: 50, width: 400 }, excludedReason: '手动' }), // 被排除
    ], { windowEnabled: true, propagating: false });
    expect(actions).toEqual([]);
  });
});

describe('localizerLineCandidates（扫描定位线接线决策）', () => {
  it('「翻层联动」关闭时不绘制定位线', () => {
    expect(
      localizerLineCandidates(frame(0), [{ paneIndex: 1, frame: frame(0) }], {
        scrollEnabled: false,
      }),
    ).toEqual([]);
  });

  it('目标帧缺失或缺几何时不绘制', () => {
    expect(localizerLineCandidates(null, [{ paneIndex: 1, frame: frame(0) }], { scrollEnabled: true })).toEqual([]);
    expect(
      localizerLineCandidates(frame(0, { position: null }), [{ paneIndex: 1, frame: frame(0) }], { scrollEnabled: true }),
    ).toEqual([]);
  });

  it('垂直平面在目标帧上投影出交线（含来源 pane 索引）', () => {
    const sagittal = frame(0, { position: [25, 0, 0], orientation: [0, 1, 0, 0, 0, -1] });
    const specs = localizerLineCandidates(frame(0), [
      { paneIndex: 1, frame: sagittal },
    ], { scrollEnabled: true });
    expect(specs).toHaveLength(1);
    expect(specs[0].paneIndex).toBe(1);
    // 矢状面 x=25 平行于目标 y 轴 → 线段行坐标恒定 = 25 / 0.5
    expect(specs[0].segment.start.y).toBeCloseTo(50, 8);
    expect(specs[0].segment.end.y).toBeCloseTo(50, 8);
  });

  it('平行平面无交线则跳过，缺失参考帧跳过', () => {
    const specs = localizerLineCandidates(frame(0), [
      { paneIndex: 1, frame: frame(10) }, // 与目标平行 → 无交线
      { paneIndex: 2, frame: null as unknown as FrameMetadata }, // 无参考帧
    ], { scrollEnabled: true });
    expect(specs).toEqual([]);
  });
});
