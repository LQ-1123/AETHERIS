import type {
  AdminOverviewResponse,
  AdminUser,
  AiModelDescriptor,
  AiPluginConfiguration,
  AiSegmentationResult,
  AiCatalog,
  AuditLogFilter,
  AuditLogPage,
  ClinicalWorkItem,
  CreatedServiceAccount,
  CreatedServiceAccountKey,
  DeviceUpdateInput,
  DiagnosticReport,
  DicomDevice,
  DicomRevision,
  ExamRequest,
  ExamRequestInput,
  ExistingStudyExamRequestInput,
  ExamRequestStudyCandidate,
  InstitutionSettings,
  InstitutionLlmUpdate,
  LifecycleStudyFilter,
  LlmTestResult,
  PatientSummary,
  PasswordResetRequest,
  QueueStudyRow,
  MprMetadata,
  MprPlaneMetadata,
  MprPlane,
  MprProjectionMode,
  ReportTemplate,
  ReportTemplateVersion,
  ReportAiDraft,
  ReportReviewEvent,
  ReportVersion,
  RoiStatistics,
  RemoteSeriesSummary,
  RemoteUser,
  ServiceAccountRecord,
  ApiScope,
  CreatedSegmentationProject,
  SegmentationMaskRecord,
  SegmentationProject,
  SegmentationSegment,
  LocalDicomNode,
  LegalHold,
  LifecycleEvent,
  LifecycleJob,
  LifecyclePolicy,
  LifecyclePolicyInput,
  LifecycleStudy,
  LifecycleSummary,
  RoutableSeries,
  ObservedDicomPeer,
  RouteDelivery,
  RouteDestination,
  RouteDestinationInput,
  RouteRule,
  RouteRuleInput,
  PurgeRequest,
  SeriesMetadata,
  SeriesSourceEntry,
  SharedAnnotationRecord,
  StructuredPayload,
  StudySummary,
  StudyQcQueueRow,
  TagRuleInput,
  TransformJob,
  TransformPreviewResponse,
  TransformSchema,
  TransformTargetType,
  VoiFunction,
  UserWindowPreset,
  WorkloadRow,
  RemotePacsStudy,
  RetrievalJob,
} from './types';

type InvokeFn = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;

export interface HotkeyPreferences { platform: 'windows' | 'macos'; schema_version: number; overrides: Record<string, string | null>; revision: number; }

let invokeCache: InvokeFn | null = null;

// Browser runtime session and remote-series registry. The desktop build uses
// Tauri IPC; the web build uses the same authenticated HTTP API as a normal
// browser client.
const WEB_SESSION_KEY = 'aetheris.web.session';
let webBaseUrl = '';
let webAccessToken = '';
let webRefreshToken = '';
let webSeriesHandle = 0;
let browserSessionBridgeInstalled = false;
const browserSessionWaiters: Array<() => void> = [];
interface BrowserFrame {
  sopUid: string;
  frameNumber: number;
  data?: ArrayBuffer;
  /** DICOM pixel interpretation needed by browser-side ROI statistics. */
  signed: boolean;
  slope: number;
  intercept: number;
  unit: string | null;
  rowSpacing: number | null;
  colSpacing: number | null;
  position?: [number, number, number] | null;
  orientation?: [number, number, number, number, number, number] | null;
}
interface BrowserSeries { studyUid: string; seriesUid: string; frames: BrowserFrame[]; metadata?: SeriesMetadata; }
interface BrowserMpr { metadata: MprMetadata; volume: Float64Array; }
const browserSeries = new Map<number, BrowserSeries>();
const browserMpr = new Map<number, BrowserMpr>();
const browserFiles = new Map<string, File>();

function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && typeof (window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ === 'object';
}

function browserSessionLoad(): void {
  if (webAccessToken) return;
  try {
    const value = JSON.parse(sessionStorage.getItem(WEB_SESSION_KEY) ?? '{}') as { baseUrl?: string; accessToken?: string; refreshToken?: string };
    webBaseUrl = value.baseUrl ?? ''; webAccessToken = value.accessToken ?? ''; webRefreshToken = value.refreshToken ?? '';
  } catch { webBaseUrl = ''; webAccessToken = ''; webRefreshToken = ''; }
}
function browserSessionSave(): void {
  sessionStorage.setItem(WEB_SESSION_KEY, JSON.stringify({ baseUrl: webBaseUrl, accessToken: webAccessToken, refreshToken: webRefreshToken }));
}
function ensureBrowserSessionBridge(): void {
  if (browserSessionBridgeInstalled || isTauriRuntime() || typeof window === 'undefined') return;
  browserSessionBridgeInstalled = true;
  window.addEventListener('message', (event: MessageEvent<unknown>) => {
    if (event.origin !== window.location.origin || !event.data || typeof event.data !== 'object') return;
    const value = event.data as { type?: string; baseUrl?: unknown; accessToken?: unknown; refreshToken?: unknown };
    if (value.type === 'aetheris-session-request') {
      if (event.source && 'postMessage' in event.source) {
        browserSessionLoad();
        (event.source as Window).postMessage({ type: 'aetheris-session', baseUrl: webBaseUrl, accessToken: webAccessToken, refreshToken: webRefreshToken }, window.location.origin);
      }
      return;
    }
    if (value.type === 'aetheris-report-context-request') {
      let context: unknown = null;
      try { context = JSON.parse(sessionStorage.getItem('aetheris.web.report-context') ?? 'null'); } catch { /* malformed context is ignored */ }
      if (event.source && 'postMessage' in event.source) (event.source as Window).postMessage({ type: 'aetheris-report-context', context }, window.location.origin);
      return;
    }
    if (value.type !== 'aetheris-session' || typeof value.accessToken !== 'string') return;
    webBaseUrl = typeof value.baseUrl === 'string' ? value.baseUrl : webBaseUrl;
    webAccessToken = value.accessToken;
    webRefreshToken = typeof value.refreshToken === 'string' ? value.refreshToken : '';
    browserSessionSave();
    while (browserSessionWaiters.length) browserSessionWaiters.shift()?.();
  });
  if (window.opener) {
    try { window.opener.postMessage({ type: 'aetheris-session-request' }, window.location.origin); } catch { /* closed opener */ }
  }
}
async function waitForBrowserSession(): Promise<void> {
  ensureBrowserSessionBridge();
  if (webAccessToken || !window.opener) return;
  await new Promise<void>((resolve) => {
    browserSessionWaiters.push(resolve);
    window.setTimeout(() => {
      const index = browserSessionWaiters.indexOf(resolve);
      if (index >= 0) browserSessionWaiters.splice(index, 1);
      resolve();
    }, 1000);
  });
}
function sendBrowserSession(child: Window): void {
  browserSessionLoad();
  ensureBrowserSessionBridge();
  const payload = { type: 'aetheris-session', baseUrl: webBaseUrl, accessToken: webAccessToken, refreshToken: webRefreshToken };
  // The child may still be loading its module graph. Repeat a few times so a
  // popup blocker-free browser receives the bridge without putting JWTs in a URL.
  for (const delay of [0, 100, 500, 1500]) {
    window.setTimeout(() => { try { child.postMessage(payload, window.location.origin); } catch { /* closed popup */ } }, delay);
  }
}
function browserEndpoint(path: string, base = webBaseUrl): string {
  const root = (base || window.location.origin).replace(/\/+$/, '');
  return `${root}/${path.replace(/^\/+/, '')}`;
}
function queryString(values: Record<string, unknown>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) if (value !== undefined && value !== null && value !== '') params.set(key, String(value));
  const encoded = params.toString(); return encoded ? `?${encoded}` : '';
}
async function browserRequest<T>(method: string, path: string, body?: unknown, retry = true): Promise<T> {
  await waitForBrowserSession();
  browserSessionLoad();
  const headers = new Headers({ Accept: 'application/json' });
  if (webAccessToken) headers.set('Authorization', `Bearer ${webAccessToken}`);
  if (body !== undefined) headers.set('Content-Type', 'application/json');
  const response = await fetch(browserEndpoint(path), { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  if (response.status === 401 && retry && webRefreshToken) {
    const refreshed = await browserRequest<{ access_token: string; refresh_token: string }>('POST', 'api/v1/auth/refresh', { refresh_token: webRefreshToken }, false);
    webAccessToken = refreshed.access_token; webRefreshToken = refreshed.refresh_token; browserSessionSave();
    return browserRequest<T>(method, path, body, false);
  }
  if (!response.ok) {
    const text = await response.text().catch(() => ''); let message = text || response.statusText || '请求失败';
    try { message = (JSON.parse(text) as { error?: string }).error || message; } catch { /* plain text */ }
    throw new Error(message);
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

/** Fetch a binary response with the same bearer/refresh semantics as JSON API calls. */
async function browserBinaryRequest(
  method: string,
  path: string,
  signal?: AbortSignal,
  retry = true,
): Promise<Response> {
  await waitForBrowserSession();
  browserSessionLoad();
  const headers = new Headers({ Accept: 'application/octet-stream, application/zip, */*' });
  if (webAccessToken) headers.set('Authorization', `Bearer ${webAccessToken}`);
  const response = await fetch(browserEndpoint(path), { method, headers, signal });
  if (response.status === 401 && retry && webRefreshToken) {
    const refreshed = await browserRequest<{ access_token: string; refresh_token: string }>(
      'POST',
      'api/v1/auth/refresh',
      { refresh_token: webRefreshToken },
      false,
    );
    webAccessToken = refreshed.access_token;
    webRefreshToken = refreshed.refresh_token;
    browserSessionSave();
    return browserBinaryRequest(method, path, signal, false);
  }
  return response;
}
async function browserPublicJson<T>(serverUrl: string, path: string, body: unknown): Promise<T> {
  const base = serverUrl.trim().replace(/\/+$/, '');
  const response = await fetch(`${base}/${path.replace(/^\/+/, '')}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body) });
  const text = await response.text().catch(() => '');
  if (!response.ok) { let message = text || response.statusText || '请求失败'; try { message = (JSON.parse(text) as { error?: string }).error || message; } catch { /* plain text */ } throw new Error(message); }
  if (!text.trim()) return undefined as T;
  return JSON.parse(text) as T;
}
async function browserLogin(serverUrl: string, username: string, password: string): Promise<RemoteUser> {
  const base = serverUrl.trim().replace(/\/+$/, '');
  const value = await browserPublicJson<{ access_token: string; refresh_token: string; user: RemoteUser }>(base, 'auth/login', { username, password });
  webBaseUrl = base; webAccessToken = value.access_token; webRefreshToken = value.refresh_token; browserSessionSave(); return value.user;
}
async function browserRequestPasswordReset(serverUrl: string, username: string, newPassword: string): Promise<void> {
  await browserPublicJson<void>(serverUrl, 'auth/password-reset-requests', { username, new_password: newPassword });
}
function dicomValue(dataset: Record<string, unknown>, tag: string): unknown { return (dataset[tag] as { Value?: unknown[] } | undefined)?.Value?.[0]; }
function dicomString(dataset: Record<string, unknown>, tag: string): string | null { const value = dicomValue(dataset, tag); return value == null ? null : String(value); }
/** PN(DICOM JSON) 的值是 {Alphabetic/Ideographic...} 对象,取 Alphabetic;纯字符串(本地解析路径)原样返回。 */
function dicomPersonName(dataset: Record<string, unknown>, tag: string): string | null {
  const value = dicomValue(dataset, tag);
  if (value == null) return null;
  if (typeof value === 'string') return value;
  const alphabetic = (value as { Alphabetic?: unknown }).Alphabetic;
  return alphabetic == null ? null : String(alphabetic);
}
function dicomNumber(dataset: Record<string, unknown>, tag: string, fallback: number): number { const value = Number(dicomValue(dataset, tag)); return Number.isFinite(value) ? value : fallback; }
function dicomNumbers(dataset: Record<string, unknown>, tag: string): number[] | null { const values = (dataset[tag] as { Value?: unknown[] } | undefined)?.Value?.map(Number).filter(Number.isFinite); return values?.length ? values : null; }
function findBytes(haystack: Uint8Array, needle: Uint8Array, from = 0): number { outer: for (let i = from; i <= haystack.length - needle.length; i += 1) { for (let j = 0; j < needle.length; j += 1) if (haystack[i + j] !== needle[j]) continue outer; return i; } return -1; }

/** 与 Tauri(Rust) 路径对齐：从 Window Center/Width 标签推导窗宽窗位预设；缺失时按位深兜底，
 * 否则浏览器部署下 activateSeries 会因 window_presets 为空而拒绝打开远程序列。 */
function windowPresetsFor(
  dataset: Record<string, unknown>,
  bits: 8 | 16,
  pixelFormat: 'gray8' | 'gray16' | 'rgb8',
): Array<{ center: number; width: number; explanation?: string | null; function: 'LINEAR' | 'LINEAR_EXACT' | 'SIGMOID' }> {
  const voiRaw = (dicomString(dataset, '00281056') ?? 'LINEAR').toUpperCase();
  const voiFunction = (['LINEAR', 'LINEAR_EXACT', 'SIGMOID'] as const).find((v) => v === voiRaw) ?? 'LINEAR';
  const centers = dicomNumbers(dataset, '00281050') ?? [];
  const widths = dicomNumbers(dataset, '00281051') ?? [];
  const presets: Array<{ center: number; width: number; explanation?: string | null; function: 'LINEAR' | 'LINEAR_EXACT' | 'SIGMOID' }> = [];
  const count = Math.min(centers.length, widths.length);
  for (let i = 0; i < count; i += 1) {
    const width = widths[i];
    if (Number.isFinite(width) && width > 0) {
      presets.push({ center: centers[i], width, function: voiFunction, explanation: 'DICOM 窗宽窗位' });
    }
  }
  if (!presets.length) {
    if (pixelFormat === 'rgb8') {
      presets.push({ center: 128, width: 256, function: 'LINEAR', explanation: 'RGB 全范围兜底' });
    } else {
      const signed = dicomNumber(dataset, '00280103', 0) === 1;
      const span = 1 << bits;
      presets.push({ center: signed ? 0 : span >> 1, width: span, function: 'LINEAR', explanation: '位深全范围兜底' });
    }
  }
  return presets;
}

async function browserOpenRemoteSeries(studyUid: string, seriesUid: string): Promise<SeriesMetadata> {
  // 序列级 WADO metadata 一次给出全量属性(BitsAllocated/Window/Position 等);
  // QIDO 列表只回索引投影,不足以渲染。
  const query = (await browserRequest<Record<string, unknown>[] | undefined>('GET', `dicomweb/studies/${encodeURIComponent(studyUid)}/series/${encodeURIComponent(seriesUid)}/metadata`)) ?? [];
  if (!query.length) throw new Error('该序列没有可用实例');
  const sourceFrames: Array<{ sopUid: string; frameNumber: number; dataset: Record<string, unknown> }> = [];
  for (const dataset of query) {
    const sopUid = dicomString(dataset, '00080018'); if (!sopUid) continue;
    const count = Math.max(1, dicomNumber(dataset, '00280008', 1));
    for (let frameNumber = 1; frameNumber <= count; frameNumber += 1) sourceFrames.push({ sopUid, frameNumber, dataset });
  }
  if (!sourceFrames.length) throw new Error('服务端实例缺少 SOPInstanceUID');
  const first = sourceFrames[0].dataset;
  const rows = Math.max(1, dicomNumber(first, '00280010', 1));
  const cols = Math.max(1, dicomNumber(first, '00280011', 1));
  const bits = dicomNumber(first, '00280100', 8) === 16 ? 16 : 8;
  const samples = dicomNumber(first, '00280002', 1);
  const photometric = dicomString(first, '00280004') ?? 'MONOCHROME2';
  const pixelFormat: 'gray8' | 'gray16' | 'rgb8' = samples > 1 ? 'rgb8' : bits === 16 ? 'gray16' : 'gray8';
  const handle = ++webSeriesHandle;
  browserSeries.set(handle, {
    studyUid,
    seriesUid,
    frames: sourceFrames.map(({ sopUid, frameNumber, dataset }) => ({
      sopUid,
      frameNumber,
      signed: dicomNumber(dataset, '00280103', 0) === 1,
      slope: dicomNumber(dataset, '00281053', 1),
      intercept: dicomNumber(dataset, '00281052', 0),
      unit: dicomString(dataset, '00541001'),
      rowSpacing: dicomNumbers(dataset, '00280030')?.[0] ?? null,
      colSpacing: dicomNumbers(dataset, '00280030')?.[1] ?? null,
      position: (() => { const value = dicomNumbers(dataset, '00200032'); return value && value.length >= 3 ? [value[0], value[1], value[2]] as [number, number, number] : null; })(),
      orientation: (() => { const value = dicomNumbers(dataset, '00200037'); return value && value.length >= 6 ? [value[0], value[1], value[2], value[3], value[4], value[5]] as [number, number, number, number, number, number] : null; })(),
    })),
  });
  const frames = sourceFrames.map(({ sopUid, frameNumber, dataset }, logicalIndex) => {
    const position = dicomNumbers(dataset, '00200032'); const orientation = dicomNumbers(dataset, '00200037'); const spacing = dicomNumbers(dataset, '00280030');
    return {
      logical_index: logicalIndex, frame_key: `${sopUid}:${frameNumber}`, sop_instance_uid: sopUid, source_frame: frameNumber,
      instance_number: Number.isFinite(Number(dicomValue(dataset, '00200013'))) ? Number(dicomValue(dataset, '00200013')) : null,
      rows, cols, bits_allocated: bits as 8 | 16, pixel_format: pixelFormat, photometric_interpretation: photometric, cine_rate_fps: null,
      quantitative: { unit: null, suvbw_factor: null, suvbw_status: null }, laterality: dicomString(dataset, '00200060'), view_position: dicomString(dataset, '00185101'), patient_orientation: [],
      position: position && position.length >= 3 ? [position[0], position[1], position[2]] as [number, number, number] : null,
      orientation: orientation && orientation.length >= 6 ? [orientation[0], orientation[1], orientation[2], orientation[3], orientation[4], orientation[5]] as [number, number, number, number, number, number] : null,
      window_presets: windowPresetsFor(dataset, bits as 8 | 16, pixelFormat), spacing: { confidence: (spacing ? 'detector' : 'none') as 'detector' | 'none', source: spacing ? 'PixelSpacing' : null, description: spacing ? 'DICOM PixelSpacing' : '未提供', row_mm: spacing?.[0] ?? null, col_mm: spacing?.[1] ?? null, column_over_row: spacing ? spacing[1] / Math.max(spacing[0], 0.0001) : 1 },
    };
  });
  const patient = {
    patient_name: dicomPersonName(first, '00100010'), patient_id: dicomString(first, '00100020'), patient_sex: dicomString(first, '00100040'), patient_birth_date: dicomString(first, '00100030'), study_date: dicomString(first, '00080020'), accession_number: dicomString(first, '00080050'), modality: dicomString(first, '00080060'), study_description: dicomString(first, '00081030'), series_description: dicomString(first, '0008103E'),
  };
  const metadata: SeriesMetadata = { handle, patient, study_uid: studyUid, series_uid: seriesUid, active_stack: 0, image_stacks: [{ index: 0, label: patient.modality || 'Series', frame_count: frames.length, rows, cols }], frames, warnings: [] };
  const entry = browserSeries.get(handle); if (entry) entry.metadata = metadata;
  return metadata;
}

async function browserChooseDicomFiles(): Promise<string[] | null> {
  const input = document.createElement('input'); input.type = 'file'; input.multiple = true; input.accept = '.dcm,.dicom,application/dicom';
  const files = await new Promise<File[]>((resolve) => { input.addEventListener('change', () => resolve(Array.from(input.files ?? [])), { once: true }); input.click(); });
  if (!files.length) return null;
  const ids = files.map((file, index) => { const id = `browser-file-${Date.now()}-${index}`; browserFiles.set(id, file); return id; });
  return ids;
}

interface ParsedBrowserDicom { dataset: Record<string, unknown>; pixels: ArrayBuffer; transferSyntax: string; }

async function parseBrowserDicom(file: File): Promise<ParsedBrowserDicom> {
  const bytes = new Uint8Array(await file.arrayBuffer()); const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = bytes.length >= 132 && String.fromCharCode(...bytes.slice(128, 132)) === 'DICM' ? 132 : 0;
  const dataset: Record<string, unknown> = {}; let transferSyntax = '1.2.840.10008.1.2.1'; let pixels = new ArrayBuffer(0);
  const text = (start: number, length: number): string => new TextDecoder('utf-8').decode(bytes.slice(start, start + length)).replace(/\0+$/, '').trim();
  const knownLong = new Set(['OB', 'OD', 'OF', 'OL', 'OV', 'OW', 'SQ', 'UC', 'UR', 'UT', 'UN']);
  const readTag = (): string => view.getUint16(offset, true).toString(16).padStart(4, '0').toUpperCase() + view.getUint16(offset + 2, true).toString(16).padStart(4, '0').toUpperCase();
  while (offset + 8 <= bytes.length) {
    const tag = readTag(); const group = view.getUint16(offset, true); const element = view.getUint16(offset + 2, true); offset += 4;
    let vr = ''; let length = 0;
    if (transferSyntax !== '1.2.840.10008.1.2') { vr = String.fromCharCode(bytes[offset], bytes[offset + 1]); offset += 2; if (knownLong.has(vr)) { offset += 2; length = view.getUint32(offset, true); offset += 4; } else { length = view.getUint16(offset, true); offset += 2; } }
    else { length = view.getUint32(offset, true); offset += 4; }
    if (length === 0xffffffff || offset + length > bytes.length) break;
    const valueStart = offset; const valueBytes = bytes.slice(offset, offset + length); offset += length;
    if (tag === '00020010') { transferSyntax = text(valueStart, length); dataset[tag] = { Value: [transferSyntax] }; continue; }
    if (tag === '7FE00010') { pixels = valueBytes.buffer.slice(valueBytes.byteOffset, valueBytes.byteOffset + valueBytes.byteLength); break; }
    let value: unknown = text(valueStart, length);
    if (['IS', 'DS'].includes(vr)) {
      const numbers = text(valueStart, length).split('\\').map(Number).filter(Number.isFinite);
      value = numbers.length > 1 ? numbers : numbers[0];
    } else if (['US', 'SS', 'UL', 'SL', 'FL', 'FD'].includes(vr)) {
      const numbers: number[] = []; const size = vr === 'US' || vr === 'SS' ? 2 : vr === 'FD' ? 8 : 4;
      for (let p = 0; p + size <= length; p += size) {
        const number = size === 2
          ? vr === 'SS' ? view.getInt16(valueStart + p, true) : view.getUint16(valueStart + p, true)
          : vr === 'SL' ? view.getInt32(valueStart + p, true)
            : size === 8 ? view.getFloat64(valueStart + p, true) : view.getFloat32(valueStart + p, true);
        numbers.push(number);
      }
      value = numbers.length > 1 ? numbers : numbers[0];
    }
    dataset[tag] = { Value: Array.isArray(value) ? value : [value] };
    if (group === 0x0002 && element === 0x0010) transferSyntax = String(value);
  }
  if (!pixels.byteLength) throw new Error(`${file.name} 缺少未压缩 PixelData`);
  if (!['1.2.840.10008.1.2', '1.2.840.10008.1.2.1', '1.2.840.10008.1.2.1.99'].includes(transferSyntax)) throw new Error(`${file.name} 使用压缩传输语法，浏览器端暂不支持`);
  return { dataset, pixels, transferSyntax };
}

async function browserOpenLocalSeries(paths: string[]): Promise<SeriesMetadata> {
  const parsed = await Promise.all(paths.map((path) => { const file = browserFiles.get(path); if (!file) throw new Error('本地文件已失效，请重新选择'); return parseBrowserDicom(file); }));
  const first = parsed[0]; const dataset = first.dataset; const rows = Math.max(1, dicomNumber(dataset, '00280010', 1)); const cols = Math.max(1, dicomNumber(dataset, '00280011', 1)); const bits = dicomNumber(dataset, '00280100', 8) === 16 ? 16 : 8; const samples = dicomNumber(dataset, '00280002', 1); const pixelFormat: 'gray8' | 'gray16' | 'rgb8' = samples > 1 ? 'rgb8' : bits === 16 ? 'gray16' : 'gray8';
  const frames = parsed.flatMap((item) => {
    const count = Math.max(1, dicomNumber(item.dataset, '00280008', 1));
    const bytesPerFrame = rows * cols * (pixelFormat === 'rgb8' ? 3 : bits / 8);
    const sopUid = dicomString(item.dataset, '00080018') ?? `local-${Math.random()}`;
    const spacing = dicomNumbers(item.dataset, '00280030');
    return Array.from({ length: count }, (_, frameNumber) => ({
      sopUid,
      frameNumber: frameNumber + 1,
      data: item.pixels.slice(frameNumber * bytesPerFrame, (frameNumber + 1) * bytesPerFrame),
      signed: dicomNumber(item.dataset, '00280103', 0) === 1,
      slope: dicomNumber(item.dataset, '00281053', 1),
      intercept: dicomNumber(item.dataset, '00281052', 0),
      unit: dicomString(item.dataset, '00541001'),
      rowSpacing: spacing?.[0] ?? null,
      colSpacing: spacing?.[1] ?? null,
      position: (() => { const value = dicomNumbers(item.dataset, '00200032'); return value && value.length >= 3 ? [value[0], value[1], value[2]] as [number, number, number] : null; })(),
      orientation: (() => { const value = dicomNumbers(item.dataset, '00200037'); return value && value.length >= 6 ? [value[0], value[1], value[2], value[3], value[4], value[5]] as [number, number, number, number, number, number] : null; })(),
    }));
  });
  const handle = ++webSeriesHandle; browserSeries.set(handle, { studyUid: '', seriesUid: '', frames });
  const patient = { patient_name: dicomPersonName(dataset, '00100010'), patient_id: dicomString(dataset, '00100020'), patient_sex: dicomString(dataset, '00100040'), patient_birth_date: dicomString(dataset, '00100030'), study_date: dicomString(dataset, '00080020'), accession_number: dicomString(dataset, '00080050'), modality: dicomString(dataset, '00080060'), study_description: dicomString(dataset, '00081030'), series_description: dicomString(dataset, '0008103E') };
  const position = dicomNumbers(dataset, '00200032');
  const orientation = dicomNumbers(dataset, '00200037');
  const windowCenter = dicomNumbers(dataset, '00281050');
  const windowWidth = dicomNumbers(dataset, '00281051');
  const frameMetadata = frames.map((source, index) => ({
    logical_index: index,
    frame_key: `${source.sopUid}:${source.frameNumber}`,
    sop_instance_uid: source.sopUid,
    source_frame: source.frameNumber,
    instance_number: index + 1,
    rows,
    cols,
    bits_allocated: bits as 8 | 16,
    pixel_format: pixelFormat,
    photometric_interpretation: dicomString(dataset, '00280004') ?? 'MONOCHROME2',
    cine_rate_fps: null,
    quantitative: { unit: dicomString(dataset, '00541001'), suvbw_factor: null, suvbw_status: null },
    laterality: null,
    view_position: null,
    patient_orientation: [],
    position: source.position ?? (position && position.length >= 3 ? [position[0], position[1], position[2]] as [number, number, number] : null),
    orientation: source.orientation ?? (orientation && orientation.length >= 6 ? [orientation[0], orientation[1], orientation[2], orientation[3], orientation[4], orientation[5]] as [number, number, number, number, number, number] : null),
    window_presets: windowCenter?.map((center, presetIndex) => ({ center, width: windowWidth?.[presetIndex] ?? windowWidth?.[0] ?? 400, function: 'LINEAR' as const })) ?? [],
    spacing: { confidence: (source.rowSpacing != null && source.colSpacing != null ? 'detector' : 'none') as 'detector' | 'none', source: source.rowSpacing != null && source.colSpacing != null ? 'PixelSpacing' : null, description: source.rowSpacing != null && source.colSpacing != null ? 'DICOM PixelSpacing' : '未提供', row_mm: source.rowSpacing, col_mm: source.colSpacing, column_over_row: source.rowSpacing != null && source.colSpacing != null ? source.colSpacing / Math.max(source.rowSpacing, 0.0001) : 1 },
  }));
  const metadata: SeriesMetadata = { handle, patient, study_uid: dicomString(dataset, '0020000D'), series_uid: dicomString(dataset, '0020000E'), active_stack: 0, image_stacks: [{ index: 0, label: patient.modality || 'Local', frame_count: frameMetadata.length, rows, cols }], frames: frameMetadata, warnings: [] };
  const entry = browserSeries.get(handle); if (entry) entry.metadata = metadata;
  return metadata;
}

async function browserLoadFrame(handle: number, frame: number, signal?: AbortSignal): Promise<ArrayBuffer> {
  browserSessionLoad(); const series = browserSeries.get(handle); const source = series?.frames[frame];
  if (!series || !source) throw new Error('影像句柄或帧不存在');
  if (source.data) return source.data.slice(0);
  if (!series.studyUid || !series.seriesUid) throw new Error('浏览器本地序列缺少影像数据');
  const path = `dicomweb/studies/${encodeURIComponent(series.studyUid)}/series/${encodeURIComponent(series.seriesUid)}/instances/${encodeURIComponent(source.sopUid)}/frames/${source.frameNumber}`;
  const response = await browserBinaryRequest('GET', path, signal);
  if (!response.ok) {
    const detail = await response.text().catch(() => response.statusText);
    throw new Error(detail || `加载第 ${frame + 1} 帧失败`);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  const marker = new TextEncoder().encode('\r\n\r\n');
  const headerEnd = findBytes(bytes, marker);
  let result: ArrayBuffer;
  if (headerEnd < 0) {
    result = bytes.buffer;
  } else {
    const bodyStart = headerEnd + marker.length;
    const headerText = new TextDecoder('ascii').decode(bytes.slice(0, headerEnd));
    const lengthMatch = /content-length:\s*(\d+)/i.exec(headerText);
    const bodyEnd = lengthMatch
      ? Math.min(bytes.length, bodyStart + Number(lengthMatch[1]))
      : (() => {
        const boundary = findBytes(bytes, new TextEncoder().encode('\r\n--'), bodyStart);
        return boundary < 0 ? bytes.length : boundary;
      })();
    result = bytes.slice(bodyStart, bodyEnd).buffer;
  }
  source.data = result.slice(0);
  return result;
}

function browserMeasureFrameRoi(
  handle: number,
  stackIndex: number,
  logicalFrame: number,
  shape: 'point' | 'rectangle' | 'ellipse',
  start: [number, number],
  end: [number, number],
): Promise<RoiStatistics> {
  const series = browserSeries.get(handle);
  const source = series?.frames[logicalFrame];
  const frame = series?.metadata?.frames[logicalFrame];
  if (!series || !source || !frame || stackIndex !== series.metadata?.active_stack) {
    return Promise.reject(new Error('影像句柄或帧不存在'));
  }
  if (frame.pixel_format === 'rgb8') return Promise.reject(new Error('彩色影像暂不提供 ROI 像素统计'));
  return browserLoadFrame(handle, logicalFrame).then((buffer) => {
    const view = new DataView(buffer);
    const values: number[] = [];
    const cols = frame.cols;
    const rows = frame.rows;
    const left = Math.min(start[0], end[0]);
    const right = Math.max(start[0], end[0]);
    const top = Math.min(start[1], end[1]);
    const bottom = Math.max(start[1], end[1]);
    const cx = (left + right) / 2;
    const cy = (top + bottom) / 2;
    const rx = (right - left) / 2;
    const ry = (bottom - top) / 2;
    const add = (col: number, row: number): void => {
      const index = row * cols + col;
      const stored = frame.bits_allocated === 16
        ? (source.signed ? view.getInt16(index * 2, true) : view.getUint16(index * 2, true))
        : (source.signed ? view.getInt8(index) : view.getUint8(index));
      const value = stored * source.slope + source.intercept;
      if (Number.isFinite(value)) values.push(value);
    };
    if (shape === 'point') {
      add(
        Math.max(0, Math.min(cols - 1, Math.round(start[0]))),
        Math.max(0, Math.min(rows - 1, Math.round(start[1]))),
      );
    } else {
      const firstCol = Math.max(0, Math.floor(left));
      const lastCol = Math.min(cols - 1, Math.ceil(right));
      const firstRow = Math.max(0, Math.floor(top));
      const lastRow = Math.min(rows - 1, Math.ceil(bottom));
      for (let row = firstRow; row <= lastRow; row += 1) for (let col = firstCol; col <= lastCol; col += 1) {
        const x = col + 0.5;
        const y = row + 0.5;
        const included = shape === 'rectangle'
          ? x >= left && x <= right && y >= top && y <= bottom
          : rx > 0 && ry > 0 && ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1;
        if (included) add(col, row);
      }
    }
    if (!values.length) throw new Error('测量区域内没有有效像素');
    const count = values.length;
    const mean = values.reduce((sum, value) => sum + value, 0) / count;
    const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / count;
    const spacing = source.rowSpacing != null && source.colSpacing != null ? source.rowSpacing * source.colSpacing : null;
    return {
      count,
      mean,
      standard_deviation: Math.sqrt(variance),
      minimum: Math.min(...values),
      maximum: Math.max(...values),
      area: shape === 'point' ? null : spacing == null ? count : spacing * count,
      area_unit: shape === 'point' ? null : spacing == null ? 'px2' : 'mm2',
      unit: source.unit,
    };
  });
}

function browserMprPlane(metadata: MprMetadata, plane: MprPlane): MprPlaneMetadata {
  return metadata.planes.find((candidate) => candidate.plane === plane)!;
}

async function browserPrepareMpr(handle: number, stackIndex: number): Promise<MprMetadata> {
  const series = browserSeries.get(handle);
  const base = series?.metadata;
  if (!series || !base || stackIndex !== base.active_stack) throw new Error('影像句柄或图像组不存在');
  const first = base.frames[0];
  if (!first || first.pixel_format === 'rgb8' || base.frames.length < 2) throw new Error('当前序列无法构建 MPR');
  const rows = first.rows;
  const cols = first.cols;
  const depth = base.frames.length;
  const spacingX = first.spacing.col_mm ?? 1;
  const spacingY = first.spacing.row_mm ?? 1;
  let spacingZ = 1;
  if (base.frames.length > 1 && base.frames[0].position && base.frames[1].position) {
    spacingZ = Math.max(0.001, Math.hypot(
      base.frames[1].position[0] - base.frames[0].position[0],
      base.frames[1].position[1] - base.frames[0].position[1],
      base.frames[1].position[2] - base.frames[0].position[2],
    ));
  }
  const volume = new Float64Array(rows * cols * depth);
  let minimum = Number.POSITIVE_INFINITY;
  let maximum = Number.NEGATIVE_INFINITY;
  for (let z = 0; z < depth; z += 1) {
    const buffer = await browserLoadFrame(handle, z);
    const view = new DataView(buffer);
    const frame = base.frames[z];
    for (let index = 0; index < rows * cols; index += 1) {
      const stored = frame.bits_allocated === 16
        ? (series.frames[z].signed ? view.getInt16(index * 2, true) : view.getUint16(index * 2, true))
        : (series.frames[z].signed ? view.getInt8(index) : view.getUint8(index));
      const value = stored * series.frames[z].slope + series.frames[z].intercept;
      minimum = Math.min(minimum, value);
      maximum = Math.max(maximum, value);
      // Keep physical values for browser-side MPR/ROI. loadVolume() below
      // performs the normalized uint16 packing expected by the WebGL shader.
      volume[z * rows * cols + index] = value;
    }
  }
  if (!Number.isFinite(minimum)) { minimum = 0; maximum = 0; }
  const axis = (values: [number, number, number]): [number, number, number] => values;
  const plane = (name: MprPlane, planeRows: number, planeCols: number, count: number, px: number, py: number, normal: [number, number, number]): MprPlaneMetadata => ({
    plane: name,
    rows: planeRows,
    cols: planeCols,
    slice_count: count,
    pixel_spacing_mm: Math.min(px, py),
    spacing_x_mm: px,
    spacing_y_mm: py,
    slice_spacing_mm: name === 'axial' ? spacingZ : name === 'coronal' ? spacingY : spacingX,
    origin: [0, 0, 0],
    x_axis: axis(name === 'sagittal' ? [0, 1, 0] : [1, 0, 0]),
    y_axis: axis(name === 'axial' ? [0, 1, 0] : [0, 0, 1]),
    normal,
  });
  const metadata: MprMetadata = {
    stack_index: stackIndex,
    dimensions: [cols, rows, depth],
    source_spacing_mm: [spacingX, spacingY, spacingZ],
    source_origin: [0, 0, 0],
    source_x_axis: [1, 0, 0],
    source_y_axis: [0, 1, 0],
    source_normal: [0, 0, 1],
    source_slices: base.frames.map((frame) => ({ frame_key: frame.frame_key, sop_instance_uid: frame.sop_instance_uid, frame_number: frame.source_frame })),
    patient_bounds_min: [0, 0, 0],
    patient_bounds_max: [cols * spacingX, rows * spacingY, depth * spacingZ],
    // Crosshair and patient bounds are expressed in the same physical
    // coordinate system used by the Viewer geometry helpers (millimetres),
    // while image points remain pixel coordinates.
    initial_crosshair: [cols * spacingX / 2, rows * spacingY / 2, depth * spacingZ / 2],
    planes: [
      plane('axial', rows, cols, depth, spacingX, spacingY, [0, 0, 1]),
      plane('coronal', depth, cols, rows, spacingX, spacingZ, [0, 1, 0]),
      plane('sagittal', depth, rows, cols, spacingY, spacingZ, [1, 0, 0]),
      // Oblique mode is client-side and starts from the axial basis. Keeping
      // a metadata entry lets the shared MPR session initialize uniformly.
      plane('oblique', rows, cols, depth, spacingX, spacingY, [0, 0, 1]),
    ],
    volume_rendering: {
      dimensions: [cols, rows, depth],
      spacing_mm: [spacingX, spacingY, spacingZ],
      value_range: [minimum, maximum],
      byte_length: volume.length * Uint16Array.BYTES_PER_ELEMENT,
      available: true,
      unavailable_reason: null,
    },
  };
  browserMpr.set(handle, { metadata, volume });
  return metadata;
}

function browserRenderMprSlice(
  handle: number,
  plane: MprPlane,
  sliceIndex: number,
  windowCenter: number,
  windowWidth: number,
  projection: MprProjectionMode,
  slabThicknessMm: number,
): ArrayBuffer {
  const mpr = browserMpr.get(handle);
  if (!mpr) throw new Error('尚未构建 MPR 体数据');
  const p = browserMprPlane(mpr.metadata, plane);
  const [cols, rows, depth] = mpr.metadata.dimensions;
  const output = new Uint8Array(p.rows * p.cols);
  const axisCount = plane === 'axial' ? depth : plane === 'coronal' ? rows : cols;
  const center = Math.max(0, Math.min(axisCount - 1, Math.round(sliceIndex)));
  const slab = projection === 'slice' ? 1 : Math.max(1, Math.round(Math.max(0.5, slabThicknessMm) / Math.max(0.001, p.slice_spacing_mm)));
  const half = Math.floor(slab / 2);
  const values = (x: number, y: number, axis: number): number => {
    const z = plane === 'axial' ? axis : y;
    const row = plane === 'sagittal' ? x : plane === 'coronal' ? axis : y;
    const col = plane === 'sagittal' ? axis : x;
    const index = z * rows * cols + row * cols + col;
    return mpr.volume[index];
  };
  const mapValue = (value: number): number => {
    const width = Math.max(1, windowWidth);
    return Math.max(0, Math.min(255, Math.round(((value - (windowCenter - 0.5)) / (width - 1) + 0.5) * 255)));
  };
  for (let y = 0; y < p.rows; y += 1) for (let x = 0; x < p.cols; x += 1) {
    let selected = values(x, y, center);
    if (projection !== 'slice') {
      for (let offset = -half; offset <= half; offset += 1) {
        const candidateAxis = Math.max(0, Math.min(axisCount - 1, center + offset));
        const candidate = values(x, y, candidateAxis);
        selected = projection === 'mip' ? Math.max(selected, candidate) : Math.min(selected, candidate);
      }
    }
    output[y * p.cols + x] = mapValue(selected);
  }
  return output.buffer;
}

function browserMeasureMprRoi(
  handle: number,
  plane: MprPlane,
  sliceIndex: number,
  shape: 'point' | 'rectangle' | 'ellipse',
  start: [number, number],
  end: [number, number],
): RoiStatistics {
  const mpr = browserMpr.get(handle);
  if (!mpr) throw new Error('尚未构建 MPR 体数据');
  const p = browserMprPlane(mpr.metadata, plane);
  const [cols, rows, depth] = mpr.metadata.dimensions;
  const axisCount = plane === 'axial' ? depth : plane === 'coronal' ? rows : cols;
  const axis = Math.max(0, Math.min(axisCount - 1, Math.round(sliceIndex)));
  const left = Math.min(start[0], end[0]);
  const right = Math.max(start[0], end[0]);
  const top = Math.min(start[1], end[1]);
  const bottom = Math.max(start[1], end[1]);
  const cx = (left + right) / 2;
  const cy = (top + bottom) / 2;
  const rx = (right - left) / 2;
  const ry = (bottom - top) / 2;
  const values: number[] = [];
  const read = (x: number, y: number): number => {
    const z = plane === 'axial' ? axis : y;
    const row = plane === 'sagittal' ? x : plane === 'coronal' ? axis : y;
    const col = plane === 'sagittal' ? axis : x;
    return mpr.volume[z * rows * cols + row * cols + col];
  };
  if (shape === 'point') {
    values.push(read(Math.max(0, Math.min(p.cols - 1, Math.round(start[0]))), Math.max(0, Math.min(p.rows - 1, Math.round(start[1])))));
  } else {
    for (let y = Math.max(0, Math.floor(top)); y <= Math.min(p.rows - 1, Math.ceil(bottom)); y += 1) {
      for (let x = Math.max(0, Math.floor(left)); x <= Math.min(p.cols - 1, Math.ceil(right)); x += 1) {
        const px = x + 0.5;
        const py = y + 0.5;
        if (shape === 'rectangle' ? px >= left && px <= right && py >= top && py <= bottom : rx > 0 && ry > 0 && ((px - cx) / rx) ** 2 + ((py - cy) / ry) ** 2 <= 1) values.push(read(x, y));
      }
    }
  }
  if (!values.length) throw new Error('测量区域内没有有效像素');
  const count = values.length;
  const mean = values.reduce((sum, value) => sum + value, 0) / count;
  const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / count;
  const spacing = (p.spacing_x_mm ?? p.pixel_spacing_mm) * (p.spacing_y_mm ?? p.pixel_spacing_mm);
  return { count, mean, standard_deviation: Math.sqrt(variance), minimum: Math.min(...values), maximum: Math.max(...values), area: shape === 'point' ? null : spacing * count, area_unit: shape === 'point' ? null : 'mm2', unit: null };
}

async function webInvoke<T>(command: string, args: Record<string, unknown> = {}): Promise<T> {
  ensureBrowserSessionBridge();
  const id = encodeURIComponent;
  switch (command) {
    case 'remote_login': return browserLogin(String(args.serverUrl ?? ''), String(args.username ?? ''), String(args.password ?? '')) as Promise<T>;
    case 'remote_logout': { if (webRefreshToken) await browserRequest('POST', 'api/v1/auth/logout', { refresh_token: webRefreshToken }).catch(() => undefined); webAccessToken = ''; webRefreshToken = ''; webBaseUrl = ''; sessionStorage.removeItem(WEB_SESSION_KEY); return undefined as T; }
    case 'request_password_reset': await browserRequestPasswordReset(String(args.serverUrl ?? ''), String(args.username ?? ''), String(args.newPassword ?? '')); return undefined as T;
    case 'discover_ca_certificate': case 'local_stack_info': return null as T;
    case 'get_hotkey_preferences': return browserRequest('GET', 'api/v1/preferences/hotkeys') as Promise<T>;
    case 'update_hotkey_preferences': return browserRequest('PATCH', 'api/v1/preferences/hotkeys', args.request) as Promise<T>;
    case 'list_window_presets': return browserRequest('GET', 'api/window-presets') as Promise<T>;
    case 'create_window_preset': return browserRequest('POST', 'api/window-presets', { modality: args.modality, name: args.name, center: args.center, width: args.width, function: args.function }) as Promise<T>;
    case 'rename_window_preset': return browserRequest('PATCH', `api/window-presets/${id(String(args.presetId))}`, { name: args.name }) as Promise<T>;
    case 'delete_window_preset': await browserRequest('DELETE', `api/window-presets/${id(String(args.presetId))}`); return undefined as T;
    case 'list_patients': return browserRequest('GET', `api/patients${queryString({ query: args.query, limit: args.limit, offset: args.offset })}`) as Promise<T>;
    case 'list_queue_studies': return browserRequest('GET', `api/queue/studies${queryString({ query: args.query, modality: args.modality, body_part: args.bodyPart, report_status: args.reportStatus, institution: args.institution, date_from: args.dateFrom, date_to: args.dateTo, sort: args.sort, order: args.order, limit: args.limit, offset: args.offset })}`) as Promise<T>;
    case 'list_patient_studies': return browserRequest('GET', `api/patients/${id(String(args.patientId))}/studies`) as Promise<T>;
    case 'list_study_series': return browserRequest('GET', `api/studies/${id(String(args.studyUid))}/series`) as Promise<T>;
    case 'open_remote_series': return browserOpenRemoteSeries(String(args.studyUid), String(args.seriesUid)) as Promise<T>;
    case 'cancel_remote_download': return undefined as T;
    case 'cancel_transfer': return undefined as T;
    case 'list_shared_annotations': return browserRequest('GET', `api/studies/${id(String(args.studyUid))}/series/${id(String(args.seriesUid))}/annotations${queryString({ since: args.since })}`) as Promise<T>;
    case 'create_shared_annotation': return browserRequest('POST', `api/studies/${id(String(args.studyUid))}/series/${id(String(args.seriesUid))}/annotations`, args.annotation) as Promise<T>;
    case 'update_shared_annotation': return browserRequest('PATCH', `api/studies/${id(String(args.studyUid))}/series/${id(String(args.seriesUid))}/annotations/${id(String(args.annotationId))}`, { expected_revision: args.expectedRevision, geometry: args.geometry, deleted: args.deleted }) as Promise<T>;
    case 'transform_schema': return browserRequest('GET', 'api/dicom/schema') as Promise<T>;
    case 'preview_clinical_transform': return browserRequest('POST', 'api/dicom/transformations/preview', { mode: 'clinical_correction', target: { target_type: args.targetType, key: args.targetKey }, rules: args.rules, reason: args.reason }) as Promise<T>;
    case 'confirm_transform': return browserRequest('POST', 'api/dicom/transformations', { job_id: args.jobId, confirmation_token: args.confirmationToken }) as Promise<T>;
    case 'transform_jobs': return browserRequest('GET', 'api/dicom/transformations') as Promise<T>;
    case 'instance_revisions_by_sop': return browserRequest('GET', `api/dicom/instances/by-sop/${id(String(args.sopUid))}/revisions`) as Promise<T>;
    case 'preview_rollback': return browserRequest('POST', `api/dicom/instances/${id(String(args.logicalId))}/rollback`, { version_id: args.versionId, reason: args.reason }) as Promise<T>;
    case 'list_worklist': return browserRequest('GET', `api/v1/worklist${queryString({ status: args.status })}`) as Promise<T>;
    case 'list_exam_requests': return browserRequest('GET', `api/v1/exam-requests${queryString({ status: args.status, limit: args.limit, offset: args.offset })}`) as Promise<T>;
    case 'create_exam_request': return browserRequest('POST', 'api/v1/exam-requests', args) as Promise<T>;
    case 'create_exam_request_for_study': return browserRequest('POST', `api/v1/exam-requests/study/${id(String(args.studyUid))}`, {
      modality: args.modality,
      body_part: args.bodyPart,
      request_type: args.requestType,
      clinical_indication: args.clinicalIndication,
      scheduled_at: args.scheduledAt ?? null,
      patient_id: args.patientId ?? null,
      patient_name: args.patientName ?? null,
      patient_sex: args.patientSex ?? null,
      patient_birth_date: args.patientBirthDate ?? null,
    }) as Promise<T>;
    case 'update_exam_request': return browserRequest('PUT', `api/v1/exam-requests/${id(String(args.requestId))}`, args) as Promise<T>;
    case 'bind_exam_request': return browserRequest('POST', `api/v1/exam-requests/${id(String(args.requestId))}/bind`, { study_uid: args.studyUid, revision: args.revision }) as Promise<T>;
    case 'exam_request_for_study': return browserRequest('GET', `api/v1/exam-requests/study/${id(String(args.studyUid))}`) as Promise<T>;
    case 'list_exam_request_study_candidates': return browserRequest('GET', `api/v1/exam-requests/study-candidates${queryString({ query: args.query, limit: args.limit })}`) as Promise<T>;
    case 'workload_report': return browserRequest('GET', `api/v1/workload${queryString({ date_from: args.dateFrom, date_to: args.dateTo })}`) as Promise<T>;
    case 'work_item_for_series': return browserRequest('GET', `api/v1/worklist/series/${id(String(args.seriesUid))}`) as Promise<T>;
    case 'study_work_items': return browserRequest('GET', `api/v1/worklist/study/${id(String(args.studyUid))}`) as Promise<T>;
    case 'claim_study': return browserRequest('POST', `api/v1/worklist/study/${id(String(args.studyUid))}/claim`) as Promise<T>;
    case 'release_study': return browserRequest('POST', `api/v1/worklist/study/${id(String(args.studyUid))}/release`) as Promise<T>;
    case 'claim_work_item': return browserRequest('POST', `api/v1/worklist/${id(String(args.workId))}/claim`, { revision: args.revision }) as Promise<T>;
    case 'release_work_item': return browserRequest('POST', `api/v1/worklist/${id(String(args.workId))}/release`, { revision: args.revision }) as Promise<T>;
    case 'list_reports': return browserRequest('GET', `api/v1/reports${queryString({ study_uid: args.studyUid })}`) as Promise<T>;
    case 'list_report_templates': return browserRequest('GET', `api/v1/report-templates${queryString({ modality: args.modality })}`) as Promise<T>;
    case 'create_report': return browserRequest('POST', 'api/v1/reports', { study_uid: args.studyUid, covered_series_uids: args.seriesUids, template_payload: args.templatePayload, is_positive: args.isPositive }) as Promise<T>;
    case 'update_report_draft': return browserRequest('PUT', `api/v1/reports/${id(String(args.reportId))}/draft`, { revision: args.revision, findings: args.findings, impression: args.impression, recommendation: args.recommendation, template_payload: args.templatePayload, is_positive: args.isPositive, clear_template_payload: args.clearTemplatePayload }) as Promise<T>;
    case 'generate_report_ai_draft': return browserRequest('POST', `api/v1/reports/${id(String(args.reportId))}/ai-draft`, { revision: args.revision, idempotency_key: args.idempotencyKey }) as Promise<T>;
    case 'apply_report_ai_draft': return browserRequest('POST', `api/v1/reports/${id(String(args.reportId))}/ai-runs/${id(String(args.runId))}/apply`) as Promise<T>;
    case 'sign_report': return browserRequest('POST', `api/v1/reports/${id(String(args.reportId))}/sign`, { revision: args.revision }) as Promise<T>;
    case 'submit_report': return browserRequest('POST', `api/v1/reports/${id(String(args.reportId))}/submit`, { revision: args.revision }) as Promise<T>;
    case 'start_report_review': return browserRequest('POST', `api/v1/reports/${id(String(args.reportId))}/review/start`, { revision: args.revision }) as Promise<T>;
    case 'approve_report': return browserRequest('POST', `api/v1/reports/${id(String(args.reportId))}/review/approve`, { revision: args.revision, modified: args.modified, findings: args.findings, impression: args.impression, recommendation: args.recommendation, review_comment: args.reviewComment }) as Promise<T>;
    case 'return_report': return browserRequest('POST', `api/v1/reports/${id(String(args.reportId))}/review/return`, { revision: args.revision, reason: args.reason }) as Promise<T>;
    case 'list_report_review_events': return browserRequest('GET', `api/v1/reports/${id(String(args.reportId))}/review-events`) as Promise<T>;
    case 'begin_report_amendment': return browserRequest('POST', `api/v1/reports/${id(String(args.reportId))}/amendments`, { reason: args.reason }) as Promise<T>;
    case 'list_report_versions': return browserRequest('GET', `api/v1/reports/${id(String(args.reportId))}/versions`) as Promise<T>;
    case 'list_study_qc': return browserRequest('GET', `api/v1/study-qc${queryString({ status: args.status, limit: args.limit, offset: args.offset })}`) as Promise<T>;
    case 'get_study_qc': return browserRequest('GET', `api/v1/studies/${id(String(args.studyUid))}/qc`) as Promise<T>;
    case 'update_study_qc': return browserRequest('PUT', `api/v1/studies/${id(String(args.studyUid))}/qc`, { revision: args.revision, status: args.status, error_type: args.errorType, comment: args.comment }) as Promise<T>;
    case 'list_segmentation_projects': return browserRequest('GET', `api/studies/${id(String(args.studyUid))}/series/${id(String(args.seriesUid))}/segmentations`) as Promise<T>;
    case 'create_segmentation_project': return browserRequest('POST', `api/studies/${id(String(args.studyUid))}/series/${id(String(args.seriesUid))}/segmentations`, args.input) as Promise<T>;
    case 'delete_segmentation_project': await browserRequest('DELETE', `api/studies/${id(String(args.studyUid))}/series/${id(String(args.seriesUid))}/segmentations/${id(String(args.projectId))}`); return undefined as T;
    case 'list_segmentation_segments': return browserRequest('GET', `api/studies/${id(String(args.studyUid))}/series/${id(String(args.seriesUid))}/segmentations/${id(String(args.projectId))}/segments${queryString({ tag: args.tag })}`) as Promise<T>;
    case 'update_segmentation_segment_tags': return browserRequest('PATCH', `api/studies/${id(String(args.studyUid))}/series/${id(String(args.seriesUid))}/segmentations/${id(String(args.projectId))}/segments/${id(String(args.segmentId))}`, args.input) as Promise<T>;
    case 'list_segmentation_masks': return browserRequest('GET', `api/studies/${id(String(args.studyUid))}/series/${id(String(args.seriesUid))}/segmentations/${id(String(args.projectId))}/masks${queryString({ sop_instance_uid: args.sopInstanceUid, frame_number: args.frameNumber })}`) as Promise<T>;
    case 'upsert_segmentation_mask': return browserRequest('PUT', `api/studies/${id(String(args.studyUid))}/series/${id(String(args.seriesUid))}/segmentations/${id(String(args.projectId))}/segments/${id(String(args.segmentId))}/mask`, args.input) as Promise<T>;
    case 'list_segmentation_volume': return browserRequest('GET', `api/studies/${id(String(args.studyUid))}/series/${id(String(args.seriesUid))}/segmentations/${id(String(args.projectId))}/segments/${id(String(args.segmentId))}/masks`) as Promise<T>;
    case 'upsert_segmentation_masks': return browserRequest('PUT', `api/studies/${id(String(args.studyUid))}/series/${id(String(args.seriesUid))}/segmentations/${id(String(args.projectId))}/segments/${id(String(args.segmentId))}/masks`, args.updates) as Promise<T>;
    case 'list_users': return browserRequest('GET', 'api/v1/users') as Promise<T>;
    case 'list_devices': return browserRequest('GET', `api/v1/devices${queryString({ status: args.status })}`) as Promise<T>;
    case 'register_device': return browserRequest('POST', 'api/v1/devices', { name: args.name, calling_ae_title: args.callingAeTitle, source_ip: args.sourceIp, modality_hint: args.modalityHint }) as Promise<T>;
    case 'approve_device': return browserRequest('POST', `api/v1/devices/${id(String(args.deviceId))}/approve`, { name: args.name, modality_hint: args.modalityHint }) as Promise<T>;
    case 'set_device_status': await browserRequest('PATCH', `api/v1/devices/${id(String(args.deviceId))}`, { status: args.status }); return undefined as T;
    case 'update_device': return browserRequest('PUT', `api/v1/devices/${id(String(args.deviceId))}`, { name: args.name, calling_ae_title: args.callingAeTitle, source_ip: args.sourceIp, modality_hint: args.modalityHint }) as Promise<T>;
    case 'delete_device': await browserRequest('DELETE', `api/v1/devices/${id(String(args.deviceId))}`); return undefined as T;
    case 'get_admin_overview': return browserRequest('GET', 'api/v1/admin/overview') as Promise<T>;
    case 'list_audit_logs': return browserRequest('GET', `api/v1/audit-logs${queryString({ username: args.username, action: args.action, outcome: args.outcome, patient_id: args.patientId, date_from: args.dateFrom, date_to: args.dateTo, limit: args.limit, offset: args.offset })}`) as Promise<T>;
    case 'list_series_sources': return browserRequest('GET', `api/v1/series-sources${queryString({ unattributed: args.unattributed, limit: args.limit, offset: args.offset })}`) as Promise<T>;
    case 'resolve_series_source': await browserRequest('POST', `api/v1/series/${id(String(args.seriesUid))}/resolve-source`, { device_id: args.deviceId }); return undefined as T;
    case 'get_institution_settings': return browserRequest('GET', 'api/v1/institution/settings') as Promise<T>;
    case 'update_institution_settings': return browserRequest('PATCH', 'api/v1/institution/settings', { review_required: args.reviewRequired, llm: args.llm }) as Promise<T>;
    case 'test_institution_llm': return browserRequest('POST', 'api/v1/institution/settings/test-llm', args.llm) as Promise<T>;
    case 'create_user': return browserRequest('POST', 'api/v1/users', { username: args.username, display_name: args.displayName, role: args.role, temporary_password: args.temporaryPassword }) as Promise<T>;
    case 'update_user': return browserRequest('PATCH', `api/v1/users/${id(String(args.userId))}`, { display_name: args.displayName, role: args.role, is_active: args.isActive }) as Promise<T>;
    case 'revoke_user_sessions': await browserRequest('POST', `api/v1/users/${id(String(args.userId))}/revoke-sessions`); return undefined as T;
    case 'list_password_reset_requests': return browserRequest('GET', 'api/v1/password-reset-requests') as Promise<T>;
    case 'review_password_reset_request': return browserRequest('POST', `api/v1/password-reset-requests/${id(String(args.requestId))}/${args.approve ? 'approve' : 'reject'}`) as Promise<T>;
    case 'list_user_permissions': return browserRequest('GET', `api/v1/users/${id(String(args.userId))}/permissions`) as Promise<T>;
    case 'list_all_user_permissions': return browserRequest('GET', 'api/v1/users/permissions') as Promise<T>;
    case 'replace_user_permissions': return browserRequest('PUT', `api/v1/users/${id(String(args.userId))}/permissions`, { permissions: args.permissions }) as Promise<T>;
    case 'list_user_device_grants': return browserRequest('GET', `api/v1/users/${id(String(args.userId))}/device-grants`) as Promise<T>;
    case 'list_all_user_device_grants': return browserRequest('GET', 'api/v1/users/device-grants') as Promise<T>;
    case 'replace_user_device_grants': return browserRequest('PUT', `api/v1/users/${id(String(args.userId))}/device-grants`, { device_ids: args.deviceIds }) as Promise<T>;
    case 'list_admin_report_templates': return browserRequest('GET', `api/v1/report-templates/manage${queryString({ modality: args.modality })}`) as Promise<T>;
    case 'create_admin_report_template': return browserRequest('POST', 'api/v1/report-templates/manage', { name: args.name, modality: args.modality, body_part: args.bodyPart, structure: args.structure, source: args.source }) as Promise<T>;
    case 'save_admin_report_template': return browserRequest('PUT', `api/v1/report-templates/manage/${id(String(args.templateId))}`, { name: args.name, body_part: args.bodyPart, structure: args.structure, source: args.source }) as Promise<T>;
    case 'publish_admin_report_template': return browserRequest('POST', `api/v1/report-templates/manage/${id(String(args.templateId))}/publish`) as Promise<T>;
    case 'archive_admin_report_template': await browserRequest('POST', `api/v1/report-templates/manage/${id(String(args.templateId))}/archive`); return undefined as T;
    case 'list_admin_report_template_versions': return browserRequest('GET', `api/v1/report-templates/manage/${id(String(args.templateId))}/versions`) as Promise<T>;
    case 'open_report_window': {
      const context = args.context ?? null;
      sessionStorage.setItem('aetheris.web.report-context', JSON.stringify(context));
      const child = window.open(`${window.location.pathname}?mode=report`, '_blank');
      if (!child) throw new Error('浏览器阻止了报告窗口，请允许弹出窗口');
      sendBrowserSession(child);
      for (const delay of [0, 100, 500]) window.setTimeout(() => { try { new BroadcastChannel('aetheris.report-context').postMessage(context); } catch { /* unavailable */ } }, delay);
      return undefined as T;
    }
    case 'open_qc_window': { const child = window.open(`${window.location.pathname}?mode=qc`, '_blank'); if (!child) throw new Error('浏览器阻止了质控窗口，请允许弹出窗口'); sendBrowserSession(child); return undefined as T; }
    case 'open_admin_window': { const child = window.open(`${window.location.pathname}?mode=admin`, '_blank'); if (!child) throw new Error('浏览器阻止了管理窗口，请允许弹出窗口'); sendBrowserSession(child); return undefined as T; }
    case 'get_report_context': {
      try {
        const context = JSON.parse(sessionStorage.getItem('aetheris.web.report-context') ?? 'null') as T;
        if (context) return context;
      } catch { /* malformed context is ignored */ }
      if (!window.opener) return null as T;
      return await new Promise<T>((resolve) => {
        let settled = false;
        const onMessage = (event: MessageEvent<unknown>): void => {
          if (event.origin !== window.location.origin || !event.data || typeof event.data !== 'object' || (event.data as { type?: string }).type !== 'aetheris-report-context') return;
          settled = true;
          window.removeEventListener('message', onMessage);
          resolve(((event.data as { context?: unknown }).context ?? null) as T);
        };
        window.addEventListener('message', onMessage);
        try { window.opener.postMessage({ type: 'aetheris-report-context-request' }, window.location.origin); } catch { /* closed opener */ }
        window.setTimeout(() => { if (!settled) { window.removeEventListener('message', onMessage); resolve(null as T); } }, 1500);
      });
    }
    case 'update_report_context': { const context = args.context ?? null; sessionStorage.setItem('aetheris.web.report-context', JSON.stringify(context)); try { new BroadcastChannel('aetheris.report-context').postMessage(context); } catch { /* unavailable */ } return undefined as T; }
    case 'begin_mpr_prefetch': case 'prefetch_mpr_slices': return 0 as T;
    case 'cancel_mpr_prefetch': case 'cancel_mpr_build': return undefined as T;
    case 'close_mpr': browserMpr.delete(Number(args.handle)); return undefined as T;
    case 'open_series': return browserOpenLocalSeries((args.paths as string[] | undefined) ?? []) as Promise<T>;
    case 'close_series': browserSeries.delete(Number(args.handle)); browserMpr.delete(Number(args.handle)); return undefined as T;
    case 'select_image_stack': { const metadata = browserSeries.get(Number(args.handle))?.metadata; if (!metadata) throw new Error('影像句柄不存在'); return metadata as T; }
    case 'measure_frame_roi': return browserMeasureFrameRoi(Number(args.handle), Number(args.stackIndex), Number(args.frameIndex), args.shape as 'point' | 'rectangle' | 'ellipse', args.start as [number, number], args.end as [number, number]) as Promise<T>;
    case 'measure_mpr_roi': return browserMeasureMprRoi(Number(args.handle), String(args.plane) as MprPlane, Number(args.sliceIndex), args.shape as 'point' | 'rectangle' | 'ellipse', args.start as [number, number], args.end as [number, number]) as T;
    case 'prepare_mpr': return browserPrepareMpr(Number(args.handle), Number(args.stackIndex)) as Promise<T>;
    case 'render_mpr_slice': {
      const request = (args.request ?? {}) as Record<string, unknown>;
      return browserRenderMprSlice(Number(request.handle), String(request.plane) as MprPlane, Number(request.sliceIndex), Number(request.windowCenter), Number(request.windowWidth), String(request.projection) as MprProjectionMode, Number(request.slabThicknessMm)) as T;
    }
    case 'list_ai_catalog': case 'refresh_ai_plugins': return { plugins: [], models: [] } as T;
    case 'list_ai_models': return [] as T;
    case 'list_ai_plugin_configurations': return [] as T;
    case 'run_ai_segmentation': throw new Error('浏览器端 AI 插件需在 Tauri Viewer 中运行');
    case 'cancel_ai_segmentation': return false as T;
    case 'build_lut': { const center = Number(args.windowCenter ?? 40); const width = Math.max(1, Number(args.windowWidth ?? 400)); const lut = new Uint8Array(65536); for (let i = 0; i < lut.length; i += 1) lut[i] = Math.max(0, Math.min(255, Math.round(((i - (center - 0.5)) / (width - 1) + 0.5) * 255))); return lut as T; }
    default: throw new Error(`浏览器端暂未接入操作：${command}`);
  }
}

async function getInvoke(): Promise<InvokeFn> {
  if (!isTauriRuntime()) return webInvoke;
  if (!invokeCache) {
    const module = await import('@tauri-apps/api/core');
    invokeCache = module.invoke as InvokeFn;
  }
  return invokeCache;
}

export async function chooseDicomFiles(): Promise<string[] | null> {
  if (!isTauriRuntime()) return browserChooseDicomFiles();
  const { open } = await import('@tauri-apps/plugin-dialog');
  const selected = await open({
    multiple: true,
    directory: false,
    filters: [{ name: 'DICOM / NIfTI', extensions: ['dcm', 'dicom', 'nii', 'gz', '*'] }],
  });
  if (!selected) return null;
  return Array.isArray(selected) ? selected : [selected];
}

export async function getHotkeyPreferences(): Promise<HotkeyPreferences[]> {
  const invoke = await getInvoke();
  return invoke<HotkeyPreferences[]>('get_hotkey_preferences');
}

export async function updateHotkeyPreferences(input: { platform: 'windows' | 'macos'; schema_version: number; overrides: Record<string, string | null>; expected_revision?: number | null }): Promise<HotkeyPreferences> {
  const invoke = await getInvoke();
  return invoke<HotkeyPreferences>('update_hotkey_preferences', { request: input });
}

export async function savePng(bytes: Uint8Array, defaultName: string): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  try {
    const { save } = await import('@tauri-apps/plugin-dialog');
    const destination = await save({ defaultPath: defaultName, filters: [{ name: 'PNG', extensions: ['png'] }] });
    if (!destination) return false;
    const invoke = await getInvoke();
    await invoke('save_png', { destination, bytes: Array.from(bytes) });
    return true;
  } catch {
    return false;
  }
}

export async function exportFromPacs(studyUid: string, seriesUid?: string): Promise<Record<string, unknown> | null> {
  if (!isTauriRuntime()) {
    const response = await browserRequest<{ job?: { id?: string } }>('POST', 'api/v1/exports', { study_uid: studyUid, series_uid: seriesUid ?? null });
    const jobId = response.job?.id;
    if (!jobId) return null;
    let status: { job?: { status?: string; error_message?: string | null } } | null = null;
    for (let attempt = 0; attempt < 60; attempt += 1) {
      status = await browserRequest('GET', `api/v1/exports/${encodeURIComponent(jobId)}`);
      const jobStatus = status?.job?.status;
      if (jobStatus === 'succeeded') break;
      if (jobStatus === 'failed' || jobStatus === 'cancelled') throw new Error(status?.job?.error_message || '导出任务未完成');
      await new Promise<void>((resolve) => window.setTimeout(resolve, 500));
    }
    if (status?.job?.status !== 'succeeded') throw new Error('导出任务超时，请稍后在传输任务中重试');
    const download = await browserBinaryRequest('GET', `api/v1/exports/${encodeURIComponent(jobId)}/download`);
    if (!download.ok) {
      const detail = await download.text().catch(() => download.statusText);
      throw new Error(detail || '导出文件下载失败');
    }
    const blob = await download.blob();
    const objectUrl = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = objectUrl;
    anchor.download = `${seriesUid ? `series-${seriesUid}` : `study-${studyUid}`}.zip`;
    anchor.rel = 'noopener';
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 0);
    return response as Record<string, unknown>;
  }
  const { save } = await import('@tauri-apps/plugin-dialog');
  const destination = await save({ defaultPath: `${seriesUid ? `series-${seriesUid}` : `study-${studyUid}`}.zip`,
    filters: [{ name: 'ZIP', extensions: ['zip'] }] });
  if (!destination) return null;
  const invoke = await getInvoke();
  return invoke('export_from_pacs', { studyUid, seriesUid, destination });
}

export type SeriesExportFormat = 'dicom' | 'nifti' | 'png';

export interface ExportMaskSlicePayload {
  slice_index: number;
  rle_runs: number[];
}

export interface ExportMaskSegmentPayload {
  segment_number: number;
  label: string;
  description: string | null;
  color: [number, number, number];
  opacity: number;
  tags: string[];
  slices: ExportMaskSlicePayload[];
}

export interface ExportAnnotationOverlayPayload {
  slice_index: number;
  png_bytes: number[];
}

export interface ExportExtrasPayload {
  annotations_json?: unknown | null;
  annotation_overlays?: ExportAnnotationOverlayPayload[];
  mask_segments?: ExportMaskSegmentPayload[];
}

export interface SeriesExportRequest {
  format: SeriesExportFormat;
  handle?: number | null;
  stackIndex?: number | null;
  studyUid?: string | null;
  seriesUid?: string | null;
  defaultStem?: string;
  windowCenter?: number | null;
  windowWidth?: number | null;
  voiFunction?: string | null;
  inverted?: boolean;
  extras?: ExportExtrasPayload | null;
}

export interface LocalExportResult {
  destination: string;
  format: string;
  slice_count: number;
  bytes_written: number;
}

export async function exportSeriesFormat(
  request: SeriesExportRequest,
): Promise<LocalExportResult | null> {
  if (!isTauriRuntime()) {
    if (request.format === 'dicom' && request.studyUid && !request.extras) {
      await exportFromPacs(request.studyUid, request.seriesUid ?? undefined);
      return {
        destination: `${request.seriesUid ?? request.studyUid}.zip`,
        format: 'dicom',
        slice_count: 0,
        bytes_written: 0,
      };
    }
    throw new Error('带标注 / 转格式序列导出请在桌面端（Tauri）使用');
  }
  const { save } = await import('@tauri-apps/plugin-dialog');
  const stem = (request.defaultStem || request.seriesUid || 'series-export')
    .replace(/[\\/:*?"<>|]/g, '_');
  const niftiBundle = request.format === 'nifti' && Boolean(
    request.extras?.annotations_json != null
    || (request.extras?.mask_segments && request.extras.mask_segments.length > 0),
  );
  const defaultPath = request.format === 'nifti'
    ? (niftiBundle ? `${stem}_nifti_bundle.zip` : `${stem}.nii.gz`)
    : request.format === 'png'
      ? `${stem}_png.zip`
      : `${stem}.zip`;
  const filters = request.format === 'nifti' && !niftiBundle
    ? [{ name: 'NIfTI (.nii.gz)', extensions: ['gz', 'nii.gz'] }]
    : [{ name: 'ZIP', extensions: ['zip'] }];
  const destination = await save({ defaultPath, filters });
  if (!destination) return null;
  const invoke = await getInvoke();
  return invoke<LocalExportResult>('export_series_format', {
    handle: request.handle ?? null,
    stackIndex: request.stackIndex ?? null,
    studyUid: request.studyUid ?? null,
    seriesUid: request.seriesUid ?? null,
    format: request.format,
    destination,
    windowCenter: request.windowCenter ?? null,
    windowWidth: request.windowWidth ?? null,
    voiFunction: request.voiFunction ?? null,
    inverted: request.inverted ?? false,
    extras: request.extras ?? null,
  });
}

export async function cancelTransfer(kind: 'exports'): Promise<void> {
  const invoke = await getInvoke(); await invoke('cancel_transfer', { kind });
}

async function routerGet<T>(path: string): Promise<T> {
  if (!isTauriRuntime()) return browserRequest<T>('GET', `api/v1/router/${path}`);
  const invoke = await getInvoke();
  return invoke<T>('router_get', { path });
}

async function routerWrite<T>(method: 'POST' | 'PUT', path: string, body: unknown): Promise<T> {
  if (!isTauriRuntime()) return browserRequest<T>(method, `api/v1/router/${path}`, body);
  const invoke = await getInvoke();
  return invoke<T>('router_write', { method, path, body });
}

async function routerDelete(path: string): Promise<void> {
  if (!isTauriRuntime()) { await browserRequest('DELETE', `api/v1/router/${path}`); return; }
  const invoke = await getInvoke();
  await invoke('router_delete', { path });
}

async function retrievalGet<T>(path: string): Promise<T> {
  if (!isTauriRuntime()) return browserRequest<T>('GET', `api/v1/retrieval/${path}`);
  const invoke = await getInvoke();
  return invoke<T>('retrieval_get', { path });
}

async function retrievalWrite<T>(method: 'POST' | 'PUT', path: string, body: unknown): Promise<T> {
  if (!isTauriRuntime()) return browserRequest<T>(method, `api/v1/retrieval/${path}`, body);
  const invoke = await getInvoke();
  return invoke<T>('retrieval_write', { method, path, body });
}

export const listRetrievalSources = (): Promise<DicomDevice[]> => retrievalGet('sources');
export const configureRetrievalSource = (
  deviceId: string,
  input: { enabled: boolean; port: number | null; use_tls: boolean; ca_pem?: string },
): Promise<DicomDevice> => retrievalWrite('PUT', `sources/${deviceId}`, input);
export const queryRetrievalSource = (
  deviceId: string,
  input: { patient_id?: string; accession_number?: string; study_date_from?: string; study_date_to?: string; modality?: string },
): Promise<RemotePacsStudy[]> => retrievalWrite('POST', `sources/${deviceId}/query`, input);
export const moveRetrievalStudy = (deviceId: string, studyInstanceUid: string): Promise<RetrievalJob> =>
  retrievalWrite('POST', `sources/${deviceId}/move`, { study_instance_uid: studyInstanceUid });
export const listRetrievalJobs = (): Promise<RetrievalJob[]> => retrievalGet('jobs');
export const getRetrievalJob = (jobId: string): Promise<RetrievalJob> => retrievalGet(`jobs/${jobId}`);
export const cancelRetrievalJob = (jobId: string): Promise<RetrievalJob> =>
  retrievalWrite('POST', `jobs/${jobId}/cancel`, {});

export const listRouteDestinations = (): Promise<RouteDestination[]> => routerGet('destinations');
export const getLocalDicomNode = (): Promise<LocalDicomNode> => routerGet('node');
export const listObservedDicomPeers = (): Promise<ObservedDicomPeer[]> => routerGet('peers?limit=200');
export const adoptObservedDicomPeer = (peerId: number, input: { name?: string; modality_hint?: string }): Promise<DicomDevice> =>
  routerWrite('POST', `peers/${peerId}/adopt`, input);
export const listRoutableSeries = (): Promise<RoutableSeries[]> => routerGet('series?limit=300');
export const saveRouteDestination = (input: RouteDestinationInput, id?: string): Promise<RouteDestination> =>
  routerWrite(id ? 'PUT' : 'POST', id ? `destinations/${id}` : 'destinations', input);
export const deleteRouteDestination = (id: string): Promise<void> => routerDelete(`destinations/${id}`);
export const testRouteDestination = (id: string): Promise<RouteDestination> =>
  routerWrite('POST', `destinations/${id}/test`, {});
export const approveRouteDestination = (id: string): Promise<RouteDestination> =>
  routerWrite('POST', `destinations/${id}/approve`, {});
export const listRouteRules = (): Promise<RouteRule[]> => routerGet('rules');
export const saveRouteRule = (input: RouteRuleInput, id?: string): Promise<RouteRule> =>
  routerWrite(id ? 'PUT' : 'POST', id ? `rules/${id}` : 'rules', input);
export const deleteRouteRule = (id: string): Promise<void> => routerDelete(`rules/${id}`);
export const listRouteDeliveries = (): Promise<RouteDelivery[]> => routerGet('deliveries?limit=200');
export const replayRouteDelivery = (id: string): Promise<{ job_id: string }> =>
  routerWrite('POST', `deliveries/${id}/replay`, {});
export const sendRouteScope = (
  destinationId: string,
  studyInstanceUid: string,
  seriesInstanceUid?: string,
): Promise<{ queued: number; skipped_as_duplicate: number; job_ids: string[] }> =>
  routerWrite('POST', 'send', {
    destination_id: destinationId,
    study_instance_uid: studyInstanceUid,
    series_instance_uid: seriesInstanceUid || null,
  });

async function lifecycleGet<T>(path: string): Promise<T> {
  if (!isTauriRuntime()) return browserRequest<T>('GET', `api/v1/lifecycle/${path}`);
  const invoke = await getInvoke();
  return invoke<T>('lifecycle_get', { path });
}

async function lifecycleWrite<T>(method: 'POST' | 'PUT', path: string, body: unknown = {}): Promise<T> {
  if (!isTauriRuntime()) return browserRequest<T>(method, `api/v1/lifecycle/${path}`, body);
  const invoke = await getInvoke();
  return invoke<T>('lifecycle_write', { method, path, body });
}

async function lifecycleDelete(path: string): Promise<void> {
  if (!isTauriRuntime()) { await browserRequest('DELETE', `api/v1/lifecycle/${path}`); return; }
  const invoke = await getInvoke();
  await invoke('lifecycle_delete', { path });
}

export const getLifecycleSummary = (): Promise<LifecycleSummary> => lifecycleGet('summary');
export const listLifecycleJobs = (): Promise<LifecycleJob[]> => lifecycleGet('jobs');
export const listLifecyclePolicies = (): Promise<LifecyclePolicy[]> => lifecycleGet('policies');
export const createLifecyclePolicy = (input: LifecyclePolicyInput): Promise<LifecyclePolicy> =>
  lifecycleWrite('POST', 'policies', input);
export const updateLifecyclePolicy = (id: string, input: LifecyclePolicyInput): Promise<LifecyclePolicy> =>
  lifecycleWrite('PUT', `policies/${id}`, input);
export const deleteLifecyclePolicy = (id: string): Promise<void> => lifecycleDelete(`policies/${id}`);
export const previewLifecyclePolicy = (id: string): Promise<Record<string, unknown>> =>
  lifecycleWrite('POST', `policies/${id}/preview`);
export const runLifecyclePolicy = (id: string): Promise<Record<string, unknown>> =>
  lifecycleWrite('POST', `policies/${id}/run`);
export const listLifecycleStudies = (filter?: LifecycleStudyFilter): Promise<LifecycleStudy[]> => {
  const qs = filter ? queryString({
    q: filter.q,
    tier: filter.tier,
    legal_hold: filter.legal_hold,
    limit: filter.limit,
    offset: filter.offset,
  }) : '';
  return lifecycleGet(`studies${qs}`);
};

async function serviceAccountsGet<T>(path: string): Promise<T> {
  const suffix = path ? `/${path}` : '';
  if (!isTauriRuntime()) return browserRequest<T>('GET', `api/v1/service-accounts${suffix}`);
  const invoke = await getInvoke();
  return invoke<T>('service_accounts_get', { path });
}

async function serviceAccountsWrite<T>(method: 'POST' | 'PUT', path: string, body: unknown = {}): Promise<T> {
  const suffix = path ? `/${path}` : '';
  if (!isTauriRuntime()) return browserRequest<T>(method, `api/v1/service-accounts${suffix}`, body);
  const invoke = await getInvoke();
  return invoke<T>('service_accounts_write', { method, path, body });
}

async function serviceAccountsDelete(path: string): Promise<void> {
  const suffix = path ? `/${path}` : '';
  if (!isTauriRuntime()) { await browserRequest('DELETE', `api/v1/service-accounts${suffix}`); return; }
  const invoke = await getInvoke();
  await invoke('service_accounts_delete', { path });
}

export const listServiceAccounts = (): Promise<ServiceAccountRecord[]> => serviceAccountsGet('');
export const createServiceAccount = (input: { name: string; scopes: ApiScope[]; expires_at?: string | null }): Promise<CreatedServiceAccount> =>
  serviceAccountsWrite('POST', '', input);
export const createServiceAccountKey = (accountId: string, expiresAt?: string | null): Promise<CreatedServiceAccountKey> =>
  serviceAccountsWrite('POST', `${accountId}/keys`, { expires_at: expiresAt ?? null });
export const revokeServiceAccountKey = (accountId: string, keyId: string): Promise<void> =>
  serviceAccountsDelete(`${accountId}/keys/${keyId}`);
export const deactivateServiceAccount = (accountId: string): Promise<void> =>
  serviceAccountsDelete(accountId);
export const moveLifecycleStudy = (studyUid: string, targetTier: 'cold' | 'quarantine'): Promise<Record<string, unknown>> =>
  lifecycleWrite('POST', `studies/${encodeURIComponent(studyUid)}/move`, { target_tier: targetTier });
export const restoreLifecycleStudy = (studyUid: string): Promise<Record<string, unknown>> =>
  lifecycleWrite('POST', `studies/${encodeURIComponent(studyUid)}/restore`);
export const listLegalHolds = (): Promise<LegalHold[]> => lifecycleGet('holds');
export const createLegalHold = (studyUid: string, reason: string): Promise<LegalHold> =>
  lifecycleWrite('POST', `studies/${encodeURIComponent(studyUid)}/holds`, { reason, expires_at: null });
export const releaseLegalHold = (id: string): Promise<void> => lifecycleDelete(`holds/${id}`);
export const listPurgeRequests = (): Promise<PurgeRequest[]> => lifecycleGet('purge-requests');
export const createPurgeRequest = (studyUid: string, reason: string): Promise<PurgeRequest> =>
  lifecycleWrite('POST', 'purge-requests', { study_instance_uid: studyUid, reason });
export const approvePurgeRequest = (id: string, graceHours: number): Promise<PurgeRequest> =>
  lifecycleWrite('POST', `purge-requests/${id}/approve`, { grace_hours: graceHours });
export const rejectPurgeRequest = (id: string): Promise<PurgeRequest> =>
  lifecycleWrite('POST', `purge-requests/${id}/reject`);
export const listLifecycleEvents = (): Promise<LifecycleEvent[]> => lifecycleGet('events');

/** 在桌面端按本地 PACS 的标准目录自动发现 CA；浏览器环境会返回 null。 */
export async function discoverCaCertificate(serverUrl: string): Promise<string | null> {
  const invoke = await getInvoke();
  return invoke<string | null>('discover_ca_certificate', { serverUrl });
}

export async function openSeries(paths: string[]): Promise<SeriesMetadata> {
  const invoke = await getInvoke();
  return invoke<SeriesMetadata>('open_series', { paths });
}

export async function listAiModels(): Promise<AiModelDescriptor[]> {
  const invoke = await getInvoke();
  return invoke<AiModelDescriptor[]>('list_ai_models');
}

export async function listAiCatalog(): Promise<AiCatalog> {
  const invoke = await getInvoke();
  return invoke<AiCatalog>('list_ai_catalog');
}

export async function refreshAiPlugins(): Promise<AiCatalog> {
  const invoke = await getInvoke();
  return invoke<AiCatalog>('refresh_ai_plugins');
}

export async function chooseAiPluginFolder(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const { open } = await import('@tauri-apps/plugin-dialog');
  const selected = await open({ multiple: false, directory: true });
  return typeof selected === 'string' ? selected : null;
}

export async function checkAiPlugin(name: string, path: string): Promise<AiCatalog> {
  if (!isTauriRuntime()) throw new Error('浏览器端不支持加载本地 AI 插件');
  const invoke = await getInvoke();
  return invoke<AiCatalog>('check_ai_plugin', { name, path });
}

export async function addAiPlugin(name: string, path: string): Promise<AiCatalog> {
  if (!isTauriRuntime()) throw new Error('浏览器端不支持加载本地 AI 插件');
  const invoke = await getInvoke();
  return invoke<AiCatalog>('add_ai_plugin', { name, path });
}

export async function listAiPluginConfigurations(): Promise<AiPluginConfiguration[]> {
  const invoke = await getInvoke();
  return invoke<AiPluginConfiguration[]>('list_ai_plugin_configurations');
}

export async function runAiSegmentation(
  handle: number,
  stackIndex: number,
  modelId: string,
): Promise<AiSegmentationResult> {
  const invoke = await getInvoke();
  return invoke<AiSegmentationResult>('run_ai_segmentation', { handle, stackIndex, modelId });
}

export async function cancelAiSegmentation(): Promise<boolean> {
  const invoke = await getInvoke();
  return invoke<boolean>('cancel_ai_segmentation');
}

export async function closeSeries(handle: number): Promise<void> {
  const invoke = await getInvoke();
  await invoke('close_series', { handle });
}

export async function selectImageStack(
  handle: number,
  stackIndex: number,
): Promise<SeriesMetadata> {
  const invoke = await getInvoke();
  return invoke<SeriesMetadata>('select_image_stack', { handle, stackIndex });
}

export async function remoteLogin(
  serverUrl: string,
  caCertPath: string | null,
  username: string,
  password: string,
): Promise<RemoteUser> {
  const invoke = await getInvoke();
  return invoke<RemoteUser>('remote_login', { serverUrl, caCertPath, username, password });
}

export async function requestPasswordReset(
  serverUrl: string,
  caCertPath: string | null,
  username: string,
  newPassword: string,
): Promise<void> {
  const invoke = await getInvoke();
  await invoke('request_password_reset', { serverUrl, caCertPath, username, newPassword });
}

export async function remoteLogout(): Promise<void> {
  const invoke = await getInvoke();
  await invoke('remote_logout');
}

export async function listWindowPresets(): Promise<UserWindowPreset[]> {
  const invoke = await getInvoke();
  return invoke<UserWindowPreset[]>('list_window_presets');
}

export async function listReportTemplates(modality?: string): Promise<ReportTemplate[]> {
  const invoke = await getInvoke();
  return invoke<ReportTemplate[]>('list_report_templates', { modality: modality ?? null });
}

export async function listAdminReportTemplates(modality?: string): Promise<ReportTemplate[]> {
  const invoke = await getInvoke();
  return invoke<ReportTemplate[]>('list_admin_report_templates', { modality: modality ?? null });
}

export async function createAdminReportTemplate(input: {
  name: string;
  modality: string;
  bodyPart: string | null;
  structure: ReportTemplate['structure'];
  source?: Record<string, unknown>;
}): Promise<ReportTemplate> {
  const invoke = await getInvoke();
  return invoke<ReportTemplate>('create_admin_report_template', {
    name: input.name,
    modality: input.modality,
    bodyPart: input.bodyPart,
    structure: input.structure,
    source: input.source ?? {},
  });
}

export async function saveAdminReportTemplate(input: {
  templateId: string;
  name: string;
  bodyPart: string | null;
  structure: ReportTemplate['structure'];
  source: Record<string, unknown>;
}): Promise<ReportTemplate> {
  const invoke = await getInvoke();
  return invoke<ReportTemplate>('save_admin_report_template', {
    templateId: input.templateId,
    name: input.name,
    bodyPart: input.bodyPart,
    structure: input.structure,
    source: input.source,
  });
}

export async function publishAdminReportTemplate(templateId: string): Promise<ReportTemplate> {
  const invoke = await getInvoke();
  return invoke<ReportTemplate>('publish_admin_report_template', { templateId });
}

export async function archiveAdminReportTemplate(templateId: string): Promise<void> {
  const invoke = await getInvoke();
  await invoke('archive_admin_report_template', { templateId });
}

export async function listAdminReportTemplateVersions(templateId: string): Promise<ReportTemplateVersion[]> {
  const invoke = await getInvoke();
  return invoke<ReportTemplateVersion[]>('list_admin_report_template_versions', { templateId });
}

export async function listReports(studyUid: string): Promise<DiagnosticReport[]> {
  const invoke = await getInvoke();
  return invoke<DiagnosticReport[]>('list_reports', { studyUid });
}

export async function listStudyQc(
  status: string | null,
  limit = 50,
  offset = 0,
): Promise<StudyQcQueueRow[]> {
  const invoke = await getInvoke();
  return invoke<StudyQcQueueRow[]>('list_study_qc', { status, limit, offset });
}

export async function getStudyQc(studyUid: string): Promise<StudyQcQueueRow> {
  const invoke = await getInvoke();
  return invoke<StudyQcQueueRow>('get_study_qc', { studyUid });
}

export async function updateStudyQc(
  studyUid: string,
  revision: number,
  status: string,
  errorType: string | null,
  comment: string | null,
): Promise<StudyQcQueueRow> {
  const invoke = await getInvoke();
  return invoke<StudyQcQueueRow>('update_study_qc', {
    studyUid,
    revision,
    status,
    errorType,
    comment,
  });
}

export async function createReport(
  studyUid: string,
  seriesUids: string[],
  payload: StructuredPayload | null,
  isPositive = false,
): Promise<DiagnosticReport> {
  const invoke = await getInvoke();
  return invoke<DiagnosticReport>('create_report', {
    studyUid,
    seriesUids,
    templatePayload: payload ?? null,
    isPositive,
  });
}

export async function updateReportDraft(
  reportId: string,
  revision: number,
  findings: string,
  impression: string,
  recommendation: string | null,
  payload: StructuredPayload | null,
  isPositive = false,
  clearTemplatePayload = false,
): Promise<DiagnosticReport> {
  const invoke = await getInvoke();
  return invoke<DiagnosticReport>('update_report_draft', {
    reportId,
    revision,
    findings,
    impression,
    recommendation,
    templatePayload: payload ?? null,
    isPositive,
    clearTemplatePayload,
  });
}

export async function generateReportAiDraft(
  reportId: string,
  revision: number,
  idempotencyKey: string,
): Promise<ReportAiDraft> {
  const invoke = await getInvoke();
  return invoke<ReportAiDraft>('generate_report_ai_draft', {
    reportId,
    revision,
    idempotencyKey,
  });
}

export async function applyReportAiDraft(reportId: string, runId: string): Promise<void> {
  const invoke = await getInvoke();
  await invoke('apply_report_ai_draft', { reportId, runId });
}

export async function signReport(reportId: string, revision: number): Promise<void> {
  const invoke = await getInvoke();
  await invoke('sign_report', { reportId, revision });
}

export async function submitReport(reportId: string, revision: number): Promise<void> {
  const invoke = await getInvoke();
  await invoke('submit_report', { reportId, revision });
}

export async function startReportReview(reportId: string, revision: number): Promise<void> {
  const invoke = await getInvoke();
  await invoke('start_report_review', { reportId, revision });
}

export async function approveReport(
  reportId: string,
  revision: number,
  modified: boolean,
  content: { findings: string; impression: string; recommendation: string | null } | null,
  reviewComment: string | null,
): Promise<void> {
  const invoke = await getInvoke();
  await invoke('approve_report', {
    reportId,
    revision,
    modified,
    findings: content?.findings ?? null,
    impression: content?.impression ?? null,
    recommendation: content?.recommendation ?? null,
    reviewComment,
  });
}

export async function returnReport(reportId: string, revision: number, reason: string): Promise<void> {
  const invoke = await getInvoke();
  await invoke('return_report', { reportId, revision, reason });
}

export async function listReportReviewEvents(reportId: string): Promise<ReportReviewEvent[]> {
  const invoke = await getInvoke();
  return invoke<ReportReviewEvent[]>('list_report_review_events', { reportId });
}

export async function beginReportAmendment(
  reportId: string,
  reason: string,
): Promise<DiagnosticReport> {
  const invoke = await getInvoke();
  return invoke<DiagnosticReport>('begin_report_amendment', { reportId, reason });
}

export async function listReportVersions(reportId: string): Promise<ReportVersion[]> {
  const invoke = await getInvoke();
  return invoke<ReportVersion[]>('list_report_versions', { reportId });
}

export async function listWorklist(status?: string): Promise<ClinicalWorkItem[]> {
  const invoke = await getInvoke();
  return invoke<ClinicalWorkItem[]>('list_worklist', { status: status ?? null });
}

export async function listExamRequests(
  status: string,
  limit = 100,
  offset = 0,
): Promise<ExamRequest[]> {
  const invoke = await getInvoke();
  return invoke<ExamRequest[]>('list_exam_requests', { status: status || null, limit, offset });
}

export async function createExamRequest(input: ExamRequestInput): Promise<ExamRequest> {
  const invoke = await getInvoke();
  return invoke<ExamRequest>('create_exam_request', { ...input });
}

export async function createExamRequestForStudy(
  studyUid: string,
  input: ExistingStudyExamRequestInput,
): Promise<ExamRequest> {
  const invoke = await getInvoke();
  return invoke<ExamRequest>('create_exam_request_for_study', { studyUid, ...input });
}

export async function updateExamRequest(
  requestId: string,
  revision: number,
  input: ExamRequestInput,
): Promise<ExamRequest> {
  const invoke = await getInvoke();
  return invoke<ExamRequest>('update_exam_request', { requestId, revision, ...input });
}

export async function bindExamRequest(
  requestId: string,
  studyUid: string,
  revision: number,
): Promise<ExamRequest> {
  const invoke = await getInvoke();
  return invoke<ExamRequest>('bind_exam_request', { requestId, studyUid, revision });
}

export async function examRequestForStudy(studyUid: string): Promise<ExamRequest | null> {
  const invoke = await getInvoke();
  return invoke<ExamRequest | null>('exam_request_for_study', { studyUid });
}

export async function listExamRequestStudyCandidates(
  query: string,
  limit = 50,
): Promise<ExamRequestStudyCandidate[]> {
  const invoke = await getInvoke();
  return invoke<ExamRequestStudyCandidate[]>('list_exam_request_study_candidates', { query, limit });
}

export async function workloadReport(dateFrom: string, dateTo: string): Promise<WorkloadRow[]> {
  const invoke = await getInvoke();
  return invoke<WorkloadRow[]>('workload_report', { dateFrom, dateTo });
}

export async function workItemForSeries(seriesUid: string): Promise<ClinicalWorkItem> {
  const invoke = await getInvoke();
  return invoke<ClinicalWorkItem>('work_item_for_series', { seriesUid });
}

export async function studyWorkItems(studyUid: string): Promise<ClinicalWorkItem[]> {
  const invoke = await getInvoke();
  return invoke<ClinicalWorkItem[]>('study_work_items', { studyUid });
}

export async function claimStudy(studyUid: string): Promise<number> {
  const invoke = await getInvoke();
  return invoke<number>('claim_study', { studyUid });
}

export async function releaseStudy(studyUid: string): Promise<void> {
  const invoke = await getInvoke();
  await invoke('release_study', { studyUid });
}

export interface ReportWindowContext {
  studyUid: string;
  seriesUid: string;
  modality: string | null;
  patientName: string;
  patientId: string | null;
  patientSex: string | null;
  patientBirthDate: string | null;
  studyDate: string | null;
  studyDescription: string | null;
  seriesDescription: string | null;
  institutionName: string;
  user: { id: number | null; role: string | null; displayName: string | null; username: string | null };
}

export async function openReportWindow(context: ReportWindowContext): Promise<void> {
  if (!isTauriRuntime()) {
    sessionStorage.setItem('aetheris.web.report-context', JSON.stringify(context));
    const child = window.open(`${window.location.pathname}?mode=report`, '_blank');
    if (!child) throw new Error('浏览器阻止了报告窗口，请允许弹出窗口');
    sendBrowserSession(child);
    for (const delay of [0, 100, 500]) window.setTimeout(() => { try { new BroadcastChannel('aetheris.report-context').postMessage(context); } catch { /* unavailable */ } }, delay);
    return;
  }
  const invoke = await getInvoke();
  await invoke('open_report_window', { context });
}

export async function openQcWindow(): Promise<void> {
  if (!isTauriRuntime()) {
    const child = window.open(`${window.location.pathname}?mode=qc`, '_blank');
    if (!child) throw new Error('浏览器阻止了质控窗口，请允许弹出窗口');
    sendBrowserSession(child);
    return;
  }
  const invoke = await getInvoke();
  await invoke('open_qc_window');
}

export async function openAdminWindow(): Promise<void> {
  if (!isTauriRuntime()) {
    const child = window.open(`${window.location.pathname}?mode=admin`, '_blank');
    if (!child) throw new Error('浏览器阻止了管理窗口，请允许弹出窗口');
    sendBrowserSession(child);
    return;
  }
  const invoke = await getInvoke();
  await invoke('open_admin_window');
}

export async function updateReportContext(context: ReportWindowContext): Promise<void> {
  const invoke = await getInvoke();
  await invoke('update_report_context', { context });
}

export async function getReportContext(): Promise<ReportWindowContext | null> {
  const invoke = await getInvoke();
  return invoke<ReportWindowContext | null>('get_report_context');
}

export async function listenReportContext(
  callback: (context: ReportWindowContext) => void,
): Promise<() => void> {
  if (!isTauriRuntime()) {
    const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('aetheris.report-context') : null;
    channel?.addEventListener('message', (event) => callback(event.data as ReportWindowContext));
    return () => { channel?.close(); };
  }
  const module = await import('@tauri-apps/api/event');
  return module.listen<ReportWindowContext>('report-context', (event) => callback(event.payload));
}

export async function listenReportWindowClosed(callback: () => void): Promise<() => void> {
  if (!isTauriRuntime()) {
    const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('aetheris.report-window-closed') : null;
    channel?.addEventListener('message', () => callback());
    return () => { channel?.close(); };
  }
  const module = await import('@tauri-apps/api/event');
  return module.listen('report-window-closed', () => callback());
}

export async function claimWorkItem(workId: string, revision: number): Promise<void> {
  const invoke = await getInvoke();
  await invoke('claim_work_item', { workId, revision });
}

export async function releaseWorkItem(workId: string, revision: number): Promise<void> {
  const invoke = await getInvoke();
  await invoke('release_work_item', { workId, revision });
}

export async function registerDevice(
  name: string,
  callingAeTitle: string,
  sourceIp: string,
  modalityHint: string | null,
): Promise<DicomDevice> {
  const invoke = await getInvoke();
  return invoke<DicomDevice>('register_device', {
    name,
    callingAeTitle,
    sourceIp,
    modalityHint,
  });
}

export async function listDevices(status?: string): Promise<DicomDevice[]> {
  const invoke = await getInvoke();
  return invoke<DicomDevice[]>('list_devices', { status: status ?? null });
}

export async function approveDevice(
  deviceId: string,
  name: string,
  modalityHint: string | null,
): Promise<DicomDevice> {
  const invoke = await getInvoke();
  return invoke<DicomDevice>('approve_device', { deviceId, name, modalityHint });
}

export async function setDeviceStatus(deviceId: string, status: string): Promise<void> {
  const invoke = await getInvoke();
  await invoke('set_device_status', { deviceId, status });
}

export async function updateDevice(deviceId: string, input: DeviceUpdateInput): Promise<DicomDevice> {
  const invoke = await getInvoke();
  return invoke<DicomDevice>('update_device', {
    deviceId,
    name: input.name,
    callingAeTitle: input.calling_ae_title ?? null,
    sourceIp: input.source_ip,
    modalityHint: input.modality_hint ?? null,
  });
}

export async function deleteDevice(deviceId: string): Promise<void> {
  const invoke = await getInvoke();
  await invoke('delete_device', { deviceId });
}

export async function getAdminOverview(): Promise<AdminOverviewResponse> {
  const invoke = await getInvoke();
  return invoke<AdminOverviewResponse>('get_admin_overview');
}

export async function listAuditLogs(filter: AuditLogFilter = {}): Promise<AuditLogPage> {
  const invoke = await getInvoke();
  return invoke<AuditLogPage>('list_audit_logs', {
    username: filter.username ?? null,
    action: filter.action ?? null,
    outcome: filter.outcome ?? null,
    patientId: filter.patient_id ?? null,
    dateFrom: filter.date_from ?? null,
    dateTo: filter.date_to ?? null,
    limit: filter.limit ?? 50,
    offset: filter.offset ?? 0,
  });
}

export async function listSeriesSources(
  unattributed: boolean,
  limit: number,
  offset: number,
): Promise<SeriesSourceEntry[]> {
  const invoke = await getInvoke();
  return invoke<SeriesSourceEntry[]>('list_series_sources', { unattributed, limit, offset });
}

export async function resolveSeriesSource(seriesUid: string, deviceId: string): Promise<void> {
  const invoke = await getInvoke();
  await invoke('resolve_series_source', { seriesUid, deviceId });
}

export async function listUsers(): Promise<AdminUser[]> {
  const invoke = await getInvoke();
  return invoke<AdminUser[]>('list_users');
}

export async function getInstitutionSettings(): Promise<InstitutionSettings> {
  const invoke = await getInvoke();
  return invoke<InstitutionSettings>('get_institution_settings');
}

export async function updateInstitutionSettings(
  reviewRequired: boolean,
  llm?: InstitutionLlmUpdate,
): Promise<InstitutionSettings> {
  const invoke = await getInvoke();
  return invoke<InstitutionSettings>('update_institution_settings', { reviewRequired, llm });
}

export async function testInstitutionLlm(llm: InstitutionLlmUpdate): Promise<LlmTestResult> {
  const invoke = await getInvoke();
  return invoke<LlmTestResult>('test_institution_llm', { llm });
}

export async function createUser(input: {
  username: string;
  displayName: string | null;
  role: string;
  temporaryPassword: string;
}): Promise<AdminUser> {
  const invoke = await getInvoke();
  return invoke<AdminUser>('create_user', input);
}

export async function updateUser(
  userId: number,
  input: { displayName?: string | null; role?: string | null; isActive?: boolean | null },
): Promise<AdminUser> {
  const invoke = await getInvoke();
  return invoke<AdminUser>('update_user', { userId, ...input });
}

export async function revokeUserSessions(userId: number): Promise<void> {
  const invoke = await getInvoke();
  await invoke('revoke_user_sessions', { userId });
}

export async function listPasswordResetRequests(): Promise<PasswordResetRequest[]> {
  const invoke = await getInvoke();
  return invoke<PasswordResetRequest[]>('list_password_reset_requests');
}

export async function reviewPasswordResetRequest(
  requestId: number,
  approve: boolean,
): Promise<PasswordResetRequest> {
  const invoke = await getInvoke();
  return invoke<PasswordResetRequest>('review_password_reset_request', { requestId, approve });
}

export async function listUserPermissions(userId: number): Promise<string[]> {
  const invoke = await getInvoke();
  return invoke<string[]>('list_user_permissions', { userId });
}

export async function listAllUserPermissions(): Promise<Record<string, string[]>> {
  const invoke = await getInvoke();
  return invoke<Record<string, string[]>>('list_all_user_permissions');
}

export async function replaceUserPermissions(userId: number, permissions: string[]): Promise<string[]> {
  const invoke = await getInvoke();
  return invoke<string[]>('replace_user_permissions', { userId, permissions });
}

export async function listUserDeviceGrants(userId: number): Promise<string[]> {
  const invoke = await getInvoke();
  return invoke<string[]>('list_user_device_grants', { userId });
}

export async function listAllUserDeviceGrants(): Promise<Record<string, string[]>> {
  const invoke = await getInvoke();
  return invoke<Record<string, string[]>>('list_all_user_device_grants');
}

export async function replaceUserDeviceGrants(
  userId: number,
  deviceIds: string[],
): Promise<string[]> {
  const invoke = await getInvoke();
  return invoke<string[]>('replace_user_device_grants', { userId, deviceIds });
}

export async function createWindowPreset(
  modality: string,
  name: string,
  center: number,
  width: number,
  functionName: VoiFunction,
): Promise<UserWindowPreset> {
  const invoke = await getInvoke();
  return invoke<UserWindowPreset>('create_window_preset', {
    modality,
    name,
    center,
    width,
    function: functionName,
  });
}

export async function renameWindowPreset(presetId: number, name: string): Promise<UserWindowPreset> {
  const invoke = await getInvoke();
  return invoke<UserWindowPreset>('rename_window_preset', { presetId, name });
}

export async function deleteWindowPreset(presetId: number): Promise<void> {
  const invoke = await getInvoke();
  await invoke('delete_window_preset', { presetId });
}

export interface LocalModeInfo {
  server_url: string;
  ca_cert_path: string;
  username: string;
  password: string;
}

/** 获取本地完整栈（内嵌 PostgreSQL + pacsd）信息；非打包版返回 null。 */
export async function localStackInfo(): Promise<LocalModeInfo | null> {
  const invoke = await getInvoke();
  return invoke<LocalModeInfo | null>('local_stack_info');
}

export async function listPatients(
  query: string,
  limit: number,
  offset: number,
): Promise<PatientSummary[]> {
  const invoke = await getInvoke();
  return invoke<PatientSummary[]>('list_patients', { query, limit, offset });
}

export interface QueueStudyFilters {
  query?: string;
  modality?: string;
  bodyPart?: string;
  reportStatus?: string;
  institution?: string;
  dateFrom?: string;
  dateTo?: string;
  sort?: 'study_date' | 'patient_name' | 'modality' | 'report_status' | 'institution';
  order?: 'asc' | 'desc';
}

export async function listQueueStudies(
  filters: QueueStudyFilters,
  limit: number,
  offset: number,
): Promise<QueueStudyRow[]> {
  const invoke = await getInvoke();
  return invoke<QueueStudyRow[]>('list_queue_studies', {
    query: filters.query ?? '',
    modality: filters.modality || null,
    bodyPart: filters.bodyPart || null,
    reportStatus: filters.reportStatus || null,
    institution: filters.institution || null,
    dateFrom: filters.dateFrom || null,
    dateTo: filters.dateTo || null,
    sort: filters.sort ?? 'study_date',
    order: filters.order ?? 'desc',
    limit,
    offset,
  });
}

export async function listPatientStudies(patientId: number): Promise<StudySummary[]> {
  const invoke = await getInvoke();
  return invoke<StudySummary[]>('list_patient_studies', { patientId });
}

export async function listStudySeries(studyUid: string): Promise<RemoteSeriesSummary[]> {
  const invoke = await getInvoke();
  return invoke<RemoteSeriesSummary[]>('list_study_series', { studyUid });
}

export async function listSharedAnnotations(
  studyUid: string,
  seriesUid: string,
  since?: string,
): Promise<SharedAnnotationRecord[]> {
  const invoke = await getInvoke();
  return invoke<SharedAnnotationRecord[]>('list_shared_annotations', { studyUid, seriesUid, since });
}

export async function createSharedAnnotation(
  studyUid: string,
  seriesUid: string,
  annotation: Record<string, unknown>,
): Promise<SharedAnnotationRecord> {
  const invoke = await getInvoke();
  return invoke<SharedAnnotationRecord>('create_shared_annotation', { studyUid, seriesUid, annotation });
}

export async function updateSharedAnnotation(
  studyUid: string,
  seriesUid: string,
  annotationId: string,
  expectedRevision: number,
  geometry: Record<string, unknown>,
  deleted: boolean,
): Promise<SharedAnnotationRecord> {
  const invoke = await getInvoke();
  return invoke<SharedAnnotationRecord>('update_shared_annotation', {
    studyUid,
    seriesUid,
    annotationId,
    expectedRevision,
    geometry,
    deleted,
  });
}

export async function listSegmentationProjects(
  studyUid: string,
  seriesUid: string,
): Promise<SegmentationProject[]> {
  const invoke = await getInvoke();
  return invoke<SegmentationProject[]>('list_segmentation_projects', { studyUid, seriesUid });
}

export async function createSegmentationProject(
  studyUid: string,
  seriesUid: string,
  input: Record<string, unknown>,
): Promise<CreatedSegmentationProject> {
  const invoke = await getInvoke();
  return invoke<CreatedSegmentationProject>('create_segmentation_project', { studyUid, seriesUid, input });
}

export async function deleteSegmentationProject(
  studyUid: string,
  seriesUid: string,
  projectId: string,
): Promise<void> {
  const invoke = await getInvoke();
  return invoke<void>('delete_segmentation_project', { studyUid, seriesUid, projectId });
}

export async function listSegmentationSegments(
  studyUid: string,
  seriesUid: string,
  projectId: string,
  tag?: string,
): Promise<SegmentationSegment[]> {
  const invoke = await getInvoke();
  return invoke<SegmentationSegment[]>('list_segmentation_segments', { studyUid, seriesUid, projectId, tag });
}

export async function updateSegmentationSegmentTags(
  studyUid: string,
  seriesUid: string,
  projectId: string,
  segmentId: string,
  tags: string[],
): Promise<SegmentationSegment> {
  const invoke = await getInvoke();
  return invoke<SegmentationSegment>('update_segmentation_segment_tags', {
    studyUid,
    seriesUid,
    projectId,
    segmentId,
    input: { tags },
  });
}

export async function listSegmentationMasks(
  studyUid: string,
  seriesUid: string,
  projectId: string,
  sopInstanceUid: string,
  frameNumber: number,
): Promise<SegmentationMaskRecord[]> {
  const invoke = await getInvoke();
  return invoke<SegmentationMaskRecord[]>('list_segmentation_masks', {
    studyUid,
    seriesUid,
    projectId,
    sopInstanceUid,
    frameNumber,
  });
}

export async function upsertSegmentationMask(
  studyUid: string,
  seriesUid: string,
  projectId: string,
  segmentId: string,
  input: Record<string, unknown>,
): Promise<SegmentationMaskRecord> {
  const invoke = await getInvoke();
  return invoke<SegmentationMaskRecord>('upsert_segmentation_mask', {
    studyUid,
    seriesUid,
    projectId,
    segmentId,
    input,
  });
}

export async function listSegmentationVolume(
  studyUid: string,
  seriesUid: string,
  projectId: string,
  segmentId: string,
): Promise<SegmentationMaskRecord[]> {
  const invoke = await getInvoke();
  return invoke<SegmentationMaskRecord[]>('list_segmentation_volume', {
    studyUid,
    seriesUid,
    projectId,
    segmentId,
  });
}

export async function upsertSegmentationMasks(
  studyUid: string,
  seriesUid: string,
  projectId: string,
  segmentId: string,
  updates: Array<Record<string, unknown>>,
): Promise<SegmentationMaskRecord[]> {
  const invoke = await getInvoke();
  return invoke<SegmentationMaskRecord[]>('upsert_segmentation_masks', {
    studyUid,
    seriesUid,
    projectId,
    segmentId,
    updates,
  });
}

export async function getTransformSchema(): Promise<TransformSchema> {
  const invoke = await getInvoke();
  return invoke<TransformSchema>('transform_schema');
}

export async function previewClinicalTransform(
  targetType: TransformTargetType,
  targetKey: string,
  rules: TagRuleInput[],
  reason: string,
): Promise<TransformPreviewResponse> {
  const invoke = await getInvoke();
  return invoke<TransformPreviewResponse>('preview_clinical_transform', {
    targetType,
    targetKey,
    rules,
    reason,
  });
}

export async function confirmTransform(
  jobId: string,
  confirmationToken: string,
): Promise<void> {
  const invoke = await getInvoke();
  await invoke('confirm_transform', { jobId, confirmationToken });
}

export async function listTransformJobs(): Promise<TransformJob[]> {
  const invoke = await getInvoke();
  return invoke<TransformJob[]>('transform_jobs');
}

export async function listInstanceRevisionsBySop(sopUid: string): Promise<DicomRevision[]> {
  const invoke = await getInvoke();
  return invoke<DicomRevision[]>('instance_revisions_by_sop', { sopUid });
}

export async function previewRollback(
  logicalId: string,
  versionId: number,
  reason: string,
): Promise<TransformPreviewResponse> {
  const invoke = await getInvoke();
  return invoke<TransformPreviewResponse>('preview_rollback', {
    logicalId,
    versionId,
    reason,
  });
}

export async function openRemoteSeries(
  studyUid: string,
  seriesUid: string,
): Promise<SeriesMetadata> {
  const invoke = await getInvoke();
  return invoke<SeriesMetadata>('open_remote_series', { studyUid, seriesUid });
}

export async function cancelRemoteDownload(): Promise<void> {
  const invoke = await getInvoke();
  await invoke('cancel_remote_download');
}

export async function buildLut(
  handle: number,
  stackIndex: number,
  frameIndex: number,
  windowCenter: number,
  windowWidth: number,
  voiFunction: VoiFunction,
): Promise<Uint8Array> {
  const invoke = await getInvoke();
  const result = await invoke<ArrayBuffer | Uint8Array | number[]>('build_lut', {
    handle,
    stackIndex,
    frameIndex,
    windowCenter,
    windowWidth,
    voiFunction,
  });
  if (result instanceof Uint8Array) return result;
  if (result instanceof ArrayBuffer) return new Uint8Array(result);
  return new Uint8Array(result);
}

export async function measureFrameRoi(
  handle: number,
  stackIndex: number,
  frameIndex: number,
  shape: 'point' | 'rectangle' | 'ellipse',
  start: [number, number],
  end: [number, number],
): Promise<RoiStatistics> {
  const invoke = await getInvoke();
  return invoke<RoiStatistics>('measure_frame_roi', {
    handle,
    stackIndex,
    frameIndex,
    shape,
    start,
    end,
  });
}

export async function measureMprRoi(
  handle: number,
  plane: MprPlane,
  sliceIndex: number,
  shape: 'point' | 'rectangle' | 'ellipse',
  start: [number, number],
  end: [number, number],
): Promise<RoiStatistics> {
  const invoke = await getInvoke();
  return invoke<RoiStatistics>('measure_mpr_roi', {
    handle,
    plane,
    sliceIndex,
    shape,
    start,
    end,
  });
}

export async function prepareMpr(handle: number, stackIndex: number): Promise<MprMetadata> {
  const invoke = await getInvoke();
  return invoke<MprMetadata>('prepare_mpr', { handle, stackIndex });
}

export async function renderMprSlice(
  handle: number,
  plane: MprPlane,
  sliceIndex: number,
  windowCenter: number,
  windowWidth: number,
  voiFunction: VoiFunction,
  projection: MprProjectionMode,
  slabThicknessMm: number,
): Promise<ArrayBuffer> {
  const invoke = await getInvoke();
  const result = await invoke<ArrayBuffer | Uint8Array | number[]>('render_mpr_slice', {
    request: {
      handle,
      plane,
      sliceIndex,
      windowCenter,
      windowWidth,
      voiFunction,
      projection,
      slabThicknessMm,
    },
  });
  if (result instanceof ArrayBuffer) return result;
  if (result instanceof Uint8Array) return result.buffer.slice(
    result.byteOffset,
    result.byteOffset + result.byteLength,
  ) as ArrayBuffer;
  return new Uint8Array(result).buffer;
}

export async function beginMprPrefetch(): Promise<number> {
  const invoke = await getInvoke();
  return invoke<number>('begin_mpr_prefetch');
}

export async function prefetchMprSlices(
  handle: number,
  generation: number,
  startSlices: [number, number, number],
  windowCenter: number,
  windowWidth: number,
  voiFunction: VoiFunction,
  projection: MprProjectionMode,
  slabThicknessMm: number,
): Promise<number> {
  const invoke = await getInvoke();
  return invoke<number>('prefetch_mpr_slices', {
    request: {
      handle,
      generation,
      startSlices,
      windowCenter,
      windowWidth,
      voiFunction,
      projection,
      slabThicknessMm,
    },
  });
}

export async function cancelMprPrefetch(): Promise<void> {
  const invoke = await getInvoke();
  await invoke('cancel_mpr_prefetch');
}

export async function closeMpr(handle: number): Promise<void> {
  const invoke = await getInvoke();
  await invoke('close_mpr', { handle });
}

export async function cancelMprBuild(): Promise<void> {
  const invoke = await getInvoke();
  await invoke('cancel_mpr_build');
}

function tauriProtocolUrl(scheme: string, path: string): string {
  const internals = (
    window as Window & {
      __TAURI_INTERNALS__?: { convertFileSrc?: (filePath: string, protocol?: string) => string };
    }
  ).__TAURI_INTERNALS__;
  const normalized = path.replace(/^\/+/, '');
  if (typeof internals?.convertFileSrc === 'function') {
    // Tauri 2 maps custom protocols to http(s)://<scheme>.localhost/ on Windows/Android
    // and <scheme>://localhost/ on macOS/Linux. Take only the prefix so `/` in path is not percent-encoded.
    const prefix = internals.convertFileSrc('', scheme).replace(/\/+$/, '');
    return `${prefix}/${normalized}`;
  }
  return `${scheme}://localhost/${normalized}`;
}

export function getFrameUrl(handle: number, stack: number, frame: number): string {
  if (!isTauriRuntime()) return browserEndpoint(`frames/${handle}/${stack}/${frame}`);
  return tauriProtocolUrl('pacs-frame', `${handle}/${stack}/${frame}`);
}

export function getVolumeUrl(handle: number): string {
  if (!isTauriRuntime()) return browserEndpoint(`volume/${handle}`);
  return tauriProtocolUrl('pacs-volume', `${handle}`);
}

export async function loadVolume(handle: number, signal?: AbortSignal): Promise<ArrayBuffer> {
  if (!isTauriRuntime()) {
    if (signal?.aborted) throw new DOMException('The operation was aborted.', 'AbortError');
    const mpr = browserMpr.get(handle);
    if (!mpr) throw new Error('尚未构建 MPR 体数据');
    const source = mpr.volume;
    const packed = new Uint16Array(source.length);
    const [minimum, maximum] = mpr.metadata.volume_rendering.value_range;
    const width = maximum - minimum;
    for (let index = 0; index < source.length; index += 1) {
      const normalized = width > Number.EPSILON ? Math.max(0, Math.min(1, (source[index] - minimum) / width)) : 0;
      packed[index] = Math.round(normalized * 65535);
    }
    return packed.buffer;
  }
  const response = await fetch(getVolumeUrl(handle), { signal });
  if (!response.ok) {
    const detail = await response.text().catch(() => response.statusText);
    throw new Error(detail || '加载三维体数据失败');
  }
  return response.arrayBuffer();
}

export async function loadFrame(
  handle: number,
  stack: number,
  frame: number,
  signal?: AbortSignal,
): Promise<ArrayBuffer> {
  if (!isTauriRuntime()) return browserLoadFrame(handle, frame, signal);
  const response = await fetch(getFrameUrl(handle, stack, frame), { signal });
  if (!response.ok) {
    const detail = await response.text().catch(() => response.statusText);
    throw new Error(detail || `加载第 ${frame + 1} 帧失败`);
  }
  return response.arrayBuffer();
}
