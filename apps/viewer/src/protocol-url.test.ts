import { afterEach, describe, expect, it, vi } from 'vitest';
import { getFrameUrl, getVolumeUrl } from './api';

describe('Tauri custom protocol URLs', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('uses Windows WebView2 http://<scheme>.localhost/ mapping without percent-encoding path slashes', () => {
    vi.stubGlobal('window', {
      __TAURI_INTERNALS__: {
        convertFileSrc: (filePath: string, protocol = 'asset') =>
          `http://${protocol}.localhost/${encodeURIComponent(filePath)}`,
      },
    });

    expect(getFrameUrl(7, 0, 12)).toBe('http://pacs-frame.localhost/7/0/12');
    expect(getVolumeUrl(7)).toBe('http://pacs-volume.localhost/7');
  });

  it('uses macOS/Linux <scheme>://localhost/ mapping when convertFileSrc returns custom scheme', () => {
    vi.stubGlobal('window', {
      __TAURI_INTERNALS__: {
        convertFileSrc: (filePath: string, protocol = 'asset') =>
          `${protocol}://localhost/${encodeURIComponent(filePath)}`,
      },
    });

    expect(getFrameUrl(7, 0, 12)).toBe('pacs-frame://localhost/7/0/12');
    expect(getVolumeUrl(7)).toBe('pacs-volume://localhost/7');
  });

  it('falls back to <scheme>://localhost/ when convertFileSrc is unavailable', () => {
    vi.stubGlobal('window', {
      __TAURI_INTERNALS__: {},
    });

    expect(getFrameUrl(7, 0, 12)).toBe('pacs-frame://localhost/7/0/12');
    expect(getVolumeUrl(7)).toBe('pacs-volume://localhost/7');
  });
});
