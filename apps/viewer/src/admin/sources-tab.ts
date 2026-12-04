import { listSeriesSources, resolveSeriesSource } from '../api';
import {
  actionButton,
  deviceOptions,
  errorMessage,
  renderLoading,
  type AdminTabContext,
} from './context';

let sourcesOffset = 0;
let sourcesFilter: 'unattributed' | 'all' = 'unattributed';
let sourcesModality = '';
const SOURCES_LIMIT = 50;

export async function renderSourcesTab(ctx: AdminTabContext): Promise<void> {
  const generation = ctx.nextRenderGeneration();
  renderLoading(ctx.body, '正在加载序列来源复核列表...');
  const [devices, entries] = await Promise.all([
    ctx.getDevices(),
    listSeriesSources(sourcesFilter === 'unattributed', SOURCES_LIMIT, sourcesOffset),
  ]);
  if (!ctx.isCurrent(generation, 'sources')) return;

  const activeDevices = devices.filter((device) => device.status === 'active');
  const filteredEntries = sourcesModality
    ? entries.filter((item) => (item.modality ?? '').toUpperCase() === sourcesModality)
    : entries;

  const fragment = document.createDocumentFragment();
  const toolbar = document.createElement('div');
  toolbar.className = 'admin-source-toolbar';

  const filterSelect = document.createElement('select');
  filterSelect.innerHTML = `
    <option value="unattributed">待归属序列（未归属/来源冲突）</option>
    <option value="all">全部序列</option>
  `;
  filterSelect.value = sourcesFilter;
  filterSelect.addEventListener('change', () => {
    sourcesFilter = filterSelect.value === 'all' ? 'all' : 'unattributed';
    sourcesOffset = 0;
    void renderSourcesTab(ctx);
  });

  const modSelect = document.createElement('select');
  const mods = Array.from(new Set(entries.map((e) => (e.modality ?? '').toUpperCase()).filter(Boolean))).sort();
  modSelect.innerHTML = `<option value="">全部模态</option>${mods
    .map((m) => `<option value="${m}">${m}</option>`)
    .join('')}`;
  modSelect.value = sourcesModality;
  modSelect.addEventListener('change', () => {
    sourcesModality = modSelect.value;
    void renderSourcesTab(ctx);
  });

  const bulkDevice = deviceOptions(devices, null, '选择批量归属设备...');
  const bulkButton = actionButton('批量归属本页', () => {
    const deviceId = bulkDevice.value;
    if (!deviceId || filteredEntries.length === 0) return;
    if (
      !window.confirm(
        `确认将当前展示的 ${filteredEntries.length} 条序列全部归属到「${
          bulkDevice.selectedOptions[0]?.textContent ?? deviceId
        }」？`,
      )
    ) {
      return;
    }
    void (async () => {
      try {
        ctx.clearError();
        for (const entry of filteredEntries) {
          await resolveSeriesSource(entry.series_uid, deviceId);
        }
        ctx.showSuccess(`已将 ${filteredEntries.length} 条序列归属至所选设备`);
        await renderSourcesTab(ctx);
      } catch (error) {
        ctx.showError(errorMessage(error));
      }
    })();
  }, 'primary');
  bulkButton.disabled = activeDevices.length === 0 || filteredEntries.length === 0;
  toolbar.append(filterSelect, modSelect, bulkDevice, bulkButton);
  fragment.append(toolbar);

  const list = document.createElement('div');
  list.className = 'admin-sources-list';
  if (filteredEntries.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'empty-hint';
    empty.textContent =
      sourcesFilter === 'unattributed'
        ? '暂无待复核的历史未归属或来源冲突序列。'
        : '当前条件下没有序列记录。';
    list.append(empty);
  } else {
    for (const entry of filteredEntries) {
      const row = document.createElement('article');
      row.className = 'admin-source-row';
      const info = document.createElement('div');
      info.className = 'admin-source-info';
      const patient = entry.patient_name
        ? `${entry.patient_name} (${entry.patient_id})`
        : entry.patient_id;
      info.innerHTML = `
        <strong>${patient} · ${entry.modality ?? 'OT'}</strong>
        <span>${entry.description ?? entry.series_uid} · ${entry.instance_count} 张 · ${
        entry.device_name ?? entry.source_status
      }</span>
      `;
      const deviceSelect = deviceOptions(devices, null, '选择设备...');
      const resolveButton = actionButton('归属', () => {
        if (!deviceSelect.value) return;
        void (async () => {
          try {
            ctx.clearError();
            await resolveSeriesSource(entry.series_uid, deviceSelect.value);
            ctx.showSuccess(`已归属序列 ${entry.description || entry.series_uid}`);
            await renderSourcesTab(ctx);
          } catch (error) {
            ctx.showError(errorMessage(error));
          }
        })();
      });
      resolveButton.disabled = activeDevices.length === 0;
      row.append(info, deviceSelect, resolveButton);
      list.append(row);
    }
  }
  fragment.append(list);

  const pager = document.createElement('div');
  pager.className = 'admin-pager';
  const prev = actionButton('上一页', () => {
    sourcesOffset = Math.max(0, sourcesOffset - SOURCES_LIMIT);
    void renderSourcesTab(ctx);
  });
  prev.disabled = sourcesOffset === 0;
  const next = actionButton('下一页', () => {
    sourcesOffset += SOURCES_LIMIT;
    void renderSourcesTab(ctx);
  });
  next.disabled = entries.length < SOURCES_LIMIT;
  pager.append(prev, next);
  fragment.append(pager);

  ctx.body.replaceChildren(fragment);
}
