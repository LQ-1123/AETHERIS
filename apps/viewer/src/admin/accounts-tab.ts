import {
  createUser,
  listAllUserPermissions,
  listUserPermissions,
  replaceUserPermissions,
  revokeUserSessions,
  updateUser,
} from '../api';
import type { AdminUser } from '../types';
import {
  accountInput,
  actionButton,
  checkboxLabel,
  errorMessage,
  renderLoading,
  roleSelect,
  type AdminTabContext,
} from './context';
import { canRoleReviewReport, canRoleViewAbnormalStudies, normalizeRolePermissions } from './helpers';

interface AccountsUiState {
  search: string;
  roleFilter: string;
  statusFilter: 'all' | 'active' | 'inactive';
}

const uiState: AccountsUiState = {
  search: '',
  roleFilter: '',
  statusFilter: 'all',
};

async function loadPermissionsMap(users: AdminUser[]): Promise<Map<number, string[]>> {
  try {
    const map = await listAllUserPermissions();
    const out = new Map<number, string[]>();
    for (const user of users) {
      out.set(user.id, map[String(user.id)] ?? []);
    }
    return out;
  } catch {
    const entries = await Promise.all(
      users.map(async (user) => [user.id, await listUserPermissions(user.id).catch(() => [])] as const),
    );
    return new Map(entries);
  }
}

export async function renderAccountsTab(ctx: AdminTabContext): Promise<void> {
  const generation = ctx.nextRenderGeneration();
  renderLoading(ctx.body, '正在加载机构账号与权限...');
  const users = await ctx.getUsers(true);
  const permsByUser = await loadPermissionsMap(users);
  if (!ctx.isCurrent(generation, 'accounts')) return;

  const fragment = document.createDocumentFragment();

  const createForm = document.createElement('form');
  createForm.className = 'admin-account-form';
  const username = accountInput('用户名', 'doctor.zhang', 'text');
  const displayName = accountInput('姓名', '张医生', 'text');
  const role = roleSelect('radiologist');
  const tempPassword = accountInput('临时密码', '至少 8 位', 'password');
  tempPassword.input.minLength = 8;
  const submit = document.createElement('button');
  submit.type = 'submit';
  submit.className = 'command-button primary';
  submit.textContent = '创建账号';
  createForm.append(username.label, displayName.label, role, tempPassword.label, submit);
  createForm.addEventListener('submit', (event) => {
    event.preventDefault();
    void (async () => {
      try {
        ctx.clearError();
        await createUser({
          username: username.input.value.trim(),
          displayName: displayName.input.value.trim() || null,
          role: role.value,
          temporaryPassword: tempPassword.input.value,
        });
        ctx.showSuccess(`已创建账号「${username.input.value.trim()}」`);
        await renderAccountsTab(ctx);
      } catch (error) {
        ctx.showError(errorMessage(error));
      }
    })();
  });
  fragment.append(createForm);

  const toolbar = document.createElement('div');
  toolbar.className = 'admin-toolbar';
  const searchInput = document.createElement('input');
  searchInput.type = 'search';
  searchInput.className = 'admin-filter-input';
  searchInput.placeholder = '按用户名或姓名筛选...';
  searchInput.value = uiState.search;

  const roleFilter = document.createElement('select');
  roleFilter.className = 'admin-filter-select';
  roleFilter.innerHTML = `
    <option value="">全部角色</option>
    <option value="admin">管理员</option>
    <option value="radiologist">放射科医师</option>
    <option value="technician">技师</option>
    <option value="viewer">只读</option>
  `;
  roleFilter.value = uiState.roleFilter;

  const statusFilter = document.createElement('select');
  statusFilter.className = 'admin-filter-select';
  statusFilter.innerHTML = `
    <option value="all">全部状态</option>
    <option value="active">仅启用</option>
    <option value="inactive">仅停用</option>
  `;
  statusFilter.value = uiState.statusFilter;

  const countBadge = document.createElement('span');
  countBadge.className = 'admin-toolbar-note';
  toolbar.append(searchInput, roleFilter, statusFilter, countBadge);
  fragment.append(toolbar);

  const list = document.createElement('div');
  list.className = 'admin-accounts-list';
  fragment.append(list);

  const renderRows = () => {
    const query = uiState.search.trim().toLowerCase();
    const filtered = users.filter((user) => {
      if (uiState.roleFilter && user.role !== uiState.roleFilter) return false;
      if (uiState.statusFilter === 'active' && !user.is_active) return false;
      if (uiState.statusFilter === 'inactive' && user.is_active) return false;
      if (!query) return true;
      return (
        user.username.toLowerCase().includes(query) ||
        (user.display_name ?? '').toLowerCase().includes(query)
      );
    });
    countBadge.textContent = `显示 ${filtered.length} / ${users.length} 个账号`;
    if (filtered.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'empty-hint';
      empty.textContent = '没有匹配的员工账号。';
      list.replaceChildren(empty);
      return;
    }

    const rows: HTMLElement[] = [];
    for (const user of filtered) {
      const card = document.createElement('article');
      card.className = 'admin-account-card admin-account-row';
      const perms = permsByUser.get(user.id) ?? [];

      const header = document.createElement('div');
      header.className = 'admin-card-head';
      header.innerHTML = `
        <div>
          <strong>${user.display_name || user.username}</strong>
          <span>@${user.username}</span>
        </div>
        <span class="admin-status" data-status="${user.is_active ? 'active' : 'disabled'}">${
          user.is_active ? '启用中' : '已停用'
        }</span>
      `;
      card.append(header);

      const controls = document.createElement('div');
      controls.className = 'admin-account-controls';
      const displayInput = document.createElement('input');
      displayInput.type = 'text';
      displayInput.value = user.display_name ?? '';
      displayInput.placeholder = '姓名';

      const selectedRole = roleSelect(user.role);
      const review = document.createElement('input');
      review.type = 'checkbox';
      review.checked = perms.includes('review_report');
      const abnormal = document.createElement('input');
      abnormal.type = 'checkbox';
      abnormal.checked = perms.includes('view_abnormal_studies');

      const syncRoleCapabilities = () => {
        const allowReview = canRoleReviewReport(selectedRole.value);
        review.disabled = !allowReview;
        if (!allowReview) review.checked = false;
        const allowAbnormal = canRoleViewAbnormalStudies(selectedRole.value);
        abnormal.disabled = !allowAbnormal;
        if (!allowAbnormal) abnormal.checked = false;
      };
      syncRoleCapabilities();
      selectedRole.addEventListener('change', syncRoleCapabilities);

      const reviewBox = checkboxLabel('审核报告', review);
      if (selectedRole.value === 'admin') {
        reviewBox.title = '后端禁止管理员账号持有临床审核权限，仅放射科医师可审核签发';
      }
      const abnormalBox = checkboxLabel('异常影像', abnormal);

      const actionCluster = document.createElement('div');
      actionCluster.className = 'admin-account-actions';
      actionCluster.append(
        actionButton('保存', () => {
          void (async () => {
            try {
              ctx.clearError();
              const nextPerms: string[] = [];
              if (review.checked) nextPerms.push('review_report');
              if (abnormal.checked) nextPerms.push('view_abnormal_studies');
              const normalized = normalizeRolePermissions(selectedRole.value, nextPerms);
              await updateUser(user.id, {
                displayName: displayInput.value.trim() || null,
                role: selectedRole.value,
              });
              await replaceUserPermissions(user.id, normalized);
              ctx.showSuccess(`已保存账号「${user.username}」的资料与权限`);
              await renderAccountsTab(ctx);
            } catch (error) {
              ctx.showError(errorMessage(error));
            }
          })();
        }, 'primary'),
        actionButton(user.is_active ? '停用' : '启用', () => {
          if (
            user.is_active &&
            !window.confirm(`确认停用账号「${user.display_name || user.username}」(@${user.username})？停用后该账号将无法登录。`)
          ) {
            return;
          }
          void (async () => {
            try {
              ctx.clearError();
              await updateUser(user.id, { isActive: !user.is_active });
              ctx.showSuccess(user.is_active ? `已停用账号「${user.username}」` : `已启用账号「${user.username}」`);
              await renderAccountsTab(ctx);
            } catch (error) {
              ctx.showError(errorMessage(error));
            }
          })();
        }),
        actionButton('强制下线', () => {
          if (
            !window.confirm(
              `确认强制注销「${user.display_name || user.username}」(@${user.username}) 的所有在线会话？对方需要重新登录。`,
            )
          ) {
            return;
          }
          void (async () => {
            try {
              ctx.clearError();
              await revokeUserSessions(user.id);
              ctx.showSuccess(`已吊销「${user.username}」的所有登录会话`);
            } catch (error) {
              ctx.showError(errorMessage(error));
            }
          })();
        }, 'warning'),
      );

      controls.append(displayInput, selectedRole, reviewBox, abnormalBox, actionCluster);
      card.append(controls);
      rows.push(card);
    }
    list.replaceChildren(...rows);
  };

  searchInput.addEventListener('input', () => {
    uiState.search = searchInput.value;
    renderRows();
  });
  roleFilter.addEventListener('change', () => {
    uiState.roleFilter = roleFilter.value;
    renderRows();
  });
  statusFilter.addEventListener('change', () => {
    uiState.statusFilter = statusFilter.value as AccountsUiState['statusFilter'];
    renderRows();
  });

  renderRows();
  ctx.body.replaceChildren(fragment);
}
