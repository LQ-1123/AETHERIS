import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  inferLocalDisplayName,
  inferLocalFormat,
  loadLocalLibrary,
  removeLocalLibraryItem,
  upsertLocalLibraryItem,
} from './local-library';

function installMemoryStorage(): void {
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
    removeItem: (key: string) => {
      data.delete(key);
    },
    clear: () => data.clear(),
  });
}

describe('local-library persistence', () => {
  beforeEach(() => {
    installMemoryStorage();
  });

  it('persists, deduplicates by path, and removes entries without disk side effects', () => {
    upsertLocalLibraryItem({
      displayName: 'brain_t1.nii.gz',
      format: 'nifti',
      paths: ['D:\\cases\\brain_t1.nii.gz'],
      modality: 'MR/NIFTI',
      frameCount: 160,
      dimensions: '256 x 256 x 160',
      now: '2026-12-04T08:00:00Z',
    });
    upsertLocalLibraryItem({
      displayName: '孙业德 · CT',
      format: 'dicom',
      paths: ['D:\\cases\\ct\\002.dcm', 'D:\\cases\\ct\\001.dcm'],
      modality: 'CT',
      frameCount: 60,
      dimensions: '512 x 512',
      now: '2026-12-04T09:00:00Z',
    });

    // Re-opening same paths updates timestamp and deduplicates even in different order.
    const updated = upsertLocalLibraryItem({
      displayName: 'brain_t1.nii.gz',
      format: 'nifti',
      paths: ['D:/cases/brain_t1.nii.gz'],
      modality: 'MR/NIFTI',
      frameCount: 160,
      dimensions: '256 x 256 x 160',
      now: '2026-12-04T10:00:00Z',
    });

    expect(updated).toHaveLength(2);
    expect(updated[0].displayName).toBe('brain_t1.nii.gz');

    const remaining = removeLocalLibraryItem(updated[0].id);
    expect(remaining).toHaveLength(1);
    expect(remaining[0].format).toBe('dicom');
    expect(loadLocalLibrary()).toHaveLength(1);
  });

  it('detects NIfTI vs DICOM format and cleans Chinese DICOM PN names', () => {
    expect(inferLocalFormat(['C:\\tmp\\seg.nii.gz'])).toBe('nifti');
    expect(inferLocalFormat(['C:\\tmp\\img.dcm'])).toBe('dicom');
    expect(inferLocalDisplayName(['C:\\tmp\\001.dcm'], '=孙业德=', '胸部平扫')).toBe('孙业德 · 胸部平扫');
    expect(inferLocalDisplayName(['C:\\tmp\\lung.nii.gz'], null, null)).toBe('lung.nii.gz');
  });
});
