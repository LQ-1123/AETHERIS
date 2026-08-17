import { describe, expect, it } from 'vitest';
import { destinationStatusText } from './router-panel';

interface RouteDestinationLike {
  enabled: boolean;
  status: string;
  last_latency_ms?: number | null;
}

const destination = (partial: RouteDestinationLike) => partial as never;

describe('destinationStatusText', () => {
  it('返回已停用文案（enabled=false，任意 status）', () => {
    expect(destinationStatusText(destination({ enabled: false, status: 'online' }))).toBe('已停用');
    expect(destinationStatusText(destination({ enabled: false, status: 'disabled' }))).toBe('已停用');
  });

  it('online 携带可选延迟', () => {
    expect(destinationStatusText(destination({ enabled: true, status: 'online' }))).toBe('在线');
    expect(
      destinationStatusText(destination({ enabled: true, status: 'online', last_latency_ms: 42 })),
    ).toBe('在线 · 42 ms');
  });

  it('覆盖 TopologyStatus 全部取值，绝不返回 undefined', () => {
    for (const status of ['recent', 'offline', 'unknown', 'disabled']) {
      const text = destinationStatusText(destination({ enabled: true, status }));
      expect(typeof text).toBe('string');
      expect(text.length).toBeGreaterThan(0);
    }
    expect(destinationStatusText(destination({ enabled: true, status: 'recent' }))).toBe('近期在线');
    expect(destinationStatusText(destination({ enabled: true, status: 'offline' }))).toBe('离线');
    expect(destinationStatusText(destination({ enabled: true, status: 'unknown' }))).toBe('未检测');
    expect(destinationStatusText(destination({ enabled: true, status: 'disabled' }))).toBe('已停用');
  });

  it('未知状态兜底为字符串而非 undefined（回归：fitLabel .slice 崩溃）', () => {
    const text = destinationStatusText(destination({ enabled: true, status: 'whatever' }));
    expect(typeof text).toBe('string');
  });
});
