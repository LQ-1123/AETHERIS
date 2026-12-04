import {
  listAllUserDeviceGrants,
  listUserDeviceGrants,
  replaceUserDeviceGrants,
} from '../api';
import type { AdminUser, DicomDevice } from '../types';
import {
  actionButton,
  checkboxLabel,
  errorMessage,
  renderLoading,
  type AdminTabContext,
} from './context';
import { collectDeviceModalities, deviceIdsForModality, filterGrantableUsers } from './helpers';

interface GrantsUiState {
  search: string;
  includeHidden: boolean;
}

const uiState: GrantsUiState = {
  search: '',
  includeHidden: false,
};

async function loadGrantsMap(users: AdminUser[]): Promise<Map<number, Set<string>>> {
  try {
    const raw = await listAllUserDeviceGrants();
    const out = new Map<number, Set<string>>();
    for (const user of users) {
      out.set(user.id, new Set(raw[String(user.id)] ?? []));
    }
    return out;
  } catch {
    const entries = await Promise.all(
      users.map(
        async (user) =>
          [user.id, new Set(await listUserDeviceGrants(user.id).catch(() => []))] as const,
      ),
    );
    return new Map(entries);
  }
}

export async function renderGrantsTab(ctx: AdminTabContext): Promise<void> {
  const generation = ctx.nextRenderGeneration();
  renderLoading(ctx.body, '正在加载设备与用户授权矩阵...');
  const [devices, users] = await Promise.all([ctx.getDevices(true), ctx.getUsers(true)]);
  const grantMap = await loadGrantsMap(users);
  if (!ctx.isCurrent(generation, 'grants')) return;

  const activeDevices: DicomDevice[] = devices.filter((device) => device.status === 'active');
  const modalities = collectDeviceModalities(activeDevices);
  const fragment = document.createDocumentFragment();

  const note = document.createElement('p');
  note.className = 'admin-helper-copy';
  note.textContent =
    '勾选的设备决定了非管理员账号在工作队列与阅片中可见的影像范围。默认隐藏管理员（全院权限）及停用账号。';
  fragment.append(note);

  const toolbar = document.createElement('div');
  toolbar.className = 'admin-toolbar';
  const searchInput = document.createElement('input');
  searchInput.type = 'search';
  searchInput.className = 'admin-filter-input';
  searchInput.placeholder = '按用户名或姓名筛选被授权人员...';
  searchInput.value = uiState.search;

  const showHiddenInput = document.createElement('input');
  showHiddenInput.type = 'checkbox';
  showHiddenInput.checked = uiState.includeHidden;
  const showHiddenBox = checkboxLabel('显示管理员与停用账号', showHiddenInput);

  const countText = document.createElement('span');
  countText.className = 'admin-toolbar-note';
  toolbar.append(searchInput, showHiddenBox, countText);
  fragment.append(toolbar);

  const list = document.createElement('div');
  list.className = 'admin-grants-list';
  fragment.append(list);

  const renderCards = () => {
    const query = uiState.search.trim().toLowerCase();
    const visibleUsers = filterGrantableUsers(users, uiState.includeHidden).filter((user) => {
      if (!query) return true;
      return (
        user.username.toLowerCase().includes(query) ||
        (user.display_name ?? '').toLowerCase().includes(query)
      );
    });
    countText.textContent = `当前显示 ${visibleUsers.length} 人 · 可授权启用设备 ${activeDevices.length} 台`;

    if (visibleUsers.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'empty-hint';
      empty.textContent = users.length === 0 ? '暂无账号。' : '没有符合条件的账号。';
      list.replaceChildren(empty);
      return;
    }

    const cards: HTMLElement[] = [];
    for (const user of visibleUsers) {
      const granted = grantMap.get(user.id) ?? new Set<string>();
      const card = document.createElement('article');
      card.className = 'admin-grant-card';
      const header = document.createElement('div');
      header.className = 'admin-card-head';
      header.innerHTML = `
        <div>
          <strong>${user.display_name || user.username}</strong>
          <span>@${user.username} · ${user.role}${user.is_active ? '' : '（已停用）'}</span>
        </div>
      `;

      const quickBar = document.createElement('div');
      quickBar.className = 'admin-inline-actions';
      const checkboxes = new Map<string, HTMLInputElement>();
      const setSelection = (ids: string[], checked: boolean) => {
        for (const id of ids) {
          const box = checkboxes.get(id);
          if (box) box.checked = checked;
        }
      };
      quickBar.append(
        actionButton('全选', () => setSelection(activeDevices.map((d) => d.id), true)),
        actionButton('清空', () => setSelection(activeDevices.map((d) => d.id), false)),
      );
      for (const modality of modalities) {
        const ids = deviceIdsForModality(activeDevices, modality);
        if (ids.length > 0) {
          quickBar.append(actionButton(`仅 ${modality}`, () => setSelection(ids, true)));
        }
      }
      quickBar.append(
        actionButton('保存授权', () => {
          void (async () => {
            try {
              ctx.clearError();
              const ids = Array.from(checkboxes.entries())
                .filter(([, input]) => input.checked)
                .map(([id]) => id);
              await replaceUserDeviceGrants(user.id, ids);
              grantMap.set(user.id, new Set(ids));
              ctx.showSuccess(`已保存「${user.display_name || user.username}」的 ${ids.length} 台设备授权`);
            } catch (error) {
              ctx.showError(errorMessage(error));
            }
          })();
        }, 'primary'),
      );
      header.append(quickBar);
      card.append(header);

      const grid = document.createElement('div');
      grid.className = 'admin-grant-grid';
      if (activeDevices.length === 0) {
        const noDev = document.createElement('span');
        noDev.className = 'empty-hint';
        noDev.textContent = '暂无已启用设备，请先在「设备接入」批准或启用设备。';
        grid.append(noDev);
      } else {
        for (const device of activeDevices) {
          const input = document.createElement('input');
          input.type = 'checkbox';
          input.checked = granted.has(device.id);
          checkboxes.set(device.id, input);
          const hint = device.modality_hint ? ` · ${device.modality_hint}` : '';
          grid.append(
            checkboxLabel(`${device.name} (${device.calling_ae_title}${hint})`, input),
          );
        }
      }
      card.append(grid);
      cards.push(card);
    }
    list.replaceChildren(...cards);
  };

  searchInput.addEventListener('input', () => {
    uiState.search = searchInput.value;
    renderCards();
  });
  showHiddenInput.addEventListener('change', () => {
    uiState.includeHidden = showHiddenInput.checked;
    renderCards();
  });

  renderCards();
  ctx.body.replaceChildren(fragment);
}
