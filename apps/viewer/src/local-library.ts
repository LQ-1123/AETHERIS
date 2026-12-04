import { formatPersonName } from './dicom-name';

export type LocalMediaFormat = 'dicom' | 'nifti';

export interface LocalLibraryItem {
  id: string;
  displayName: string;
  format: LocalMediaFormat;
  paths: string[];
  modality: string | null;
  frameCount: number;
  dimensions: string;
  addedAt: string;
  lastOpenedAt: string;
}

export const LOCAL_LIBRARY_STORAGE_KEY = 'aetheris.local-library.v1';

function storage(): Storage | null {
  try {
    return typeof globalThis !== 'undefined' && 'localStorage' in globalThis
      ? globalThis.localStorage
      : null;
  } catch {
    return null;
  }
}

export function normalizePath(path: string): string {
  return path.trim().replace(/\\/g, '/');
}

export function canonicalPathKey(paths: string[]): string {
  return paths
    .map(normalizePath)
    .filter(Boolean)
    .sort((a, b) => a.localeCompare(b))
    .join('\n');
}

export function isNiftiPath(path: string): boolean {
  const lower = path.trim().toLowerCase();
  return lower.endsWith('.nii') || lower.endsWith('.nii.gz');
}

export function inferLocalFormat(paths: string[]): LocalMediaFormat {
  return paths.some(isNiftiPath) ? 'nifti' : 'dicom';
}

export function pathBasename(path: string): string {
  const normalized = normalizePath(path).replace(/\/+$/, '');
  const idx = normalized.lastIndexOf('/');
  return idx >= 0 ? normalized.slice(idx + 1) : normalized;
}

export function inferLocalDisplayName(
  paths: string[],
  patientName: string | null | undefined,
  seriesDescription: string | null | undefined,
): string {
  const formattedPatient = formatPersonName(patientName);
  const desc = seriesDescription?.trim();
  const base = paths.length ? pathBasename(paths[0]) : '本地影像';
  if (inferLocalFormat(paths) === 'nifti') {
    return desc && desc !== base ? `${desc} (${base})` : base;
  }
  if (formattedPatient && desc) return `${formattedPatient} · ${desc}`;
  if (formattedPatient) return formattedPatient;
  if (desc) return desc;
  return base || '本地 DICOM 影像';
}

export function loadLocalLibrary(): LocalLibraryItem[] {
  const store = storage();
  if (!store) return [];
  const raw = store.getItem(LOCAL_LIBRARY_STORAGE_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is LocalLibraryItem => (
        Boolean(item)
        && typeof item.id === 'string'
        && typeof item.displayName === 'string'
        && (item.format === 'dicom' || item.format === 'nifti')
        && Array.isArray(item.paths)
        && item.paths.length > 0
      ))
      .sort((a, b) => b.lastOpenedAt.localeCompare(a.lastOpenedAt));
  } catch {
    return [];
  }
}

function saveLocalLibrary(items: LocalLibraryItem[]): void {
  const store = storage();
  if (!store) return;
  try {
    store.setItem(LOCAL_LIBRARY_STORAGE_KEY, JSON.stringify(items));
  } catch {
    /* ignore storage quota failures */
  }
}

export function upsertLocalLibraryItem(entry: {
  displayName: string;
  format: LocalMediaFormat;
  paths: string[];
  modality?: string | null;
  frameCount: number;
  dimensions: string;
  now?: string;
}): LocalLibraryItem[] {
  const cleanedPaths = entry.paths.map((item) => item.trim()).filter(Boolean);
  if (!cleanedPaths.length) return loadLocalLibrary();

  const key = canonicalPathKey(cleanedPaths);
  const now = entry.now ?? new Date().toISOString();
  const current = loadLocalLibrary();
  const existing = current.find((item) => canonicalPathKey(item.paths) === key);

  const nextItem: LocalLibraryItem = {
    id: existing?.id ?? `local-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    displayName: entry.displayName.trim() || pathBasename(cleanedPaths[0]) || '本地影像',
    format: entry.format,
    paths: cleanedPaths,
    modality: entry.modality ?? existing?.modality ?? null,
    frameCount: entry.frameCount,
    dimensions: entry.dimensions,
    addedAt: existing?.addedAt ?? now,
    lastOpenedAt: now,
  };

  const nextList = [nextItem, ...current.filter((item) => canonicalPathKey(item.paths) !== key)];
  saveLocalLibrary(nextList);
  return nextList;
}

/** 仅从本地打开记录中移除条目，绝不删除磁盘源文件。 */
export function removeLocalLibraryItem(id: string): LocalLibraryItem[] {
  const next = loadLocalLibrary().filter((item) => item.id !== id);
  saveLocalLibrary(next);
  return next;
}
