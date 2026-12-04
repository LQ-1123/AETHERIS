import {
  createServiceAccount,
  createServiceAccountKey,
  deactivateServiceAccount,
  listServiceAccounts,
  revokeServiceAccountKey,
} from '../api';
import type { ApiScope, ServiceAccountRecord } from '../types';
import {
  accountInput,
  actionButton,
  checkboxLabel,
  errorMessage,
  renderLoading,
  type AdminTabContext,
} from './context';
import { formatDateTime } from './helpers';

const ALL_SCOPES: Array<{ scope: ApiScope; label: string }> = [
  { scope: 'search', label: '检索 (search)' },
  { scope: 'read', label: '读取影像 (read)' },
  { scope: 'upload', label: '上传 (upload)' },
  { scope: 'export', label: '导出 (export)' },
  { scope: 'route', label: '路由转发 (route)' },
  { scope: 'admin', label: '管理接口 (admin)' },
];

interface LatestKeyBanner {
  accountName: string;
  keyId: string;
  apiKey: string;
}

let latestKeyBanner: LatestKeyBanner | null = null;

export async function renderServiceAccountsTab(ctx: AdminTabContext): Promise<void> {
  const generation = ctx.nextRenderGeneration();
  renderLoading(ctx.body, '正在加载服务账号与集成密钥...');
  let accounts: ServiceAccountRecord[] = [];
  try {
    accounts = await listServiceAccounts();
  } catch (error) {
    if (!ctx.isCurrent(generation, 'service-accounts')) return;
    ctx.showError(errorMessage(error));
  }
  if (!ctx.isCurrent(generation, 'service-accounts')) return;

  const fragment = document.createDocumentFragment();

  if (latestKeyBanner) {
    const banner = document.createElement('section');
    banner.className = 'admin-key-reveal';
    banner.innerHTML = `
      <div>
        <strong>一次性 API Key（${latestKeyBanner.accountName} · Key ID: ${latestKeyBanner.keyId}）</strong>
        <p>请立即复制保存。关闭或刷新页面后将无法再次查看完整明文密钥。</p>
        <code class="admin-key-code">${latestKeyBanner.apiKey}</code>
      </div>
    `;
    const btnGroup = document.createElement('div');
    btnGroup.className = 'admin-inline-actions';
    btnGroup.append(
      actionButton('复制密钥', () => {
        if (!latestKeyBanner) return;
        void navigator.clipboard?.writeText(latestKeyBanner.apiKey).then(() => {
          ctx.showSuccess('已复制 API Key 到剪贴板');
        });
      }, 'primary'),
      actionButton('我已保存并关闭', () => {
        latestKeyBanner = null;
        void renderServiceAccountsTab(ctx);
      }),
    );
    banner.append(btnGroup);
    fragment.append(banner);
  }

  const form = document.createElement('form');
  form.className = 'admin-service-account-form';
  const nameInput = accountInput('集成方名称', '例如：RIS-Gateway / AI-Nodule', 'text');
  const expiryInput = accountInput('过期日期（可选）', '', 'date');
  expiryInput.input.required = false;

  const scopeWrap = document.createElement('div');
  scopeWrap.className = 'admin-scope-grid';
  const scopeInputs = new Map<ApiScope, HTMLInputElement>();
  for (const item of ALL_SCOPES) {
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = item.scope === 'search' || item.scope === 'read';
    scopeInputs.set(item.scope, box);
    scopeWrap.append(checkboxLabel(item.label, box));
  }

  const submit = document.createElement('button');
  submit.type = 'submit';
  submit.className = 'command-button primary';
  submit.textContent = '创建服务账号并签发密钥';
  form.append(nameInput.label, expiryInput.label, scopeWrap, submit);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const scopes = Array.from(scopeInputs.entries())
      .filter(([, el]) => el.checked)
      .map(([scope]) => scope);
    if (scopes.length === 0) {
      ctx.showError('请至少选择一个 API 作用域');
      return;
    }
    const expiresAt = expiryInput.input.value ? `${expiryInput.input.value}T23:59:59Z` : null;
    void (async () => {
      try {
        ctx.clearError();
        const created = await createServiceAccount({
          name: nameInput.input.value.trim(),
          scopes,
          expires_at: expiresAt,
        });
        latestKeyBanner = {
          accountName: created.account.name,
          keyId: created.key_id,
          apiKey: created.api_key,
        };
        ctx.showSuccess(`已创建服务账号「${created.account.name}」并生成初始 API Key`);
        await renderServiceAccountsTab(ctx);
      } catch (error) {
        ctx.showError(errorMessage(error));
      }
    })();
  });
  fragment.append(form);

  const list = document.createElement('div');
  list.className = 'admin-devices-list';
  if (accounts.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'empty-hint';
    empty.textContent = '暂无服务账号。可为 HIS / RIS / AI 辅助诊断系统签发独立 API Key。';
    list.append(empty);
  } else {
    for (const account of accounts) {
      const card = document.createElement('article');
      card.className = 'admin-device-card';
      const info = document.createElement('div');
      info.className = 'admin-device-info';
      const lastUsed = account.last_used_at ? formatDateTime(account.last_used_at) : '尚未使用';
      const expText = account.expires_at ? ` · 到期 ${formatDateTime(account.expires_at)}` : ' · 长期有效';
      info.innerHTML = `
        <strong>${account.name}</strong>
        <span>作用域：${account.scopes.join(', ') || '无'} · 创建于 ${formatDateTime(account.created_at)}${expText} · 最近调用 ${lastUsed}</span>
      `;
      const status = document.createElement('span');
      status.className = 'admin-status';
      status.dataset.status = account.is_active ? 'active' : 'disabled';
      status.textContent = account.is_active ? '启用中' : '已停用';

      const actions = document.createElement('div');
      actions.className = 'admin-inline-actions';
      if (account.is_active) {
        actions.append(
          actionButton('签发新 Key', () => {
            void (async () => {
              try {
                ctx.clearError();
                const issued = await createServiceAccountKey(account.id, null);
                latestKeyBanner = {
                  accountName: account.name,
                  keyId: issued.key_id,
                  apiKey: issued.api_key,
                };
                ctx.showSuccess(`已为「${account.name}」签发新 Key (${issued.key_id})`);
                await renderServiceAccountsTab(ctx);
              } catch (error) {
                ctx.showError(errorMessage(error));
              }
            })();
          }, 'primary'),
          actionButton('吊销指定 Key', () => {
            const keyId = window.prompt(`请输入要吊销的「${account.name}」Key ID（前缀）：`);
            if (!keyId || !keyId.trim()) return;
            void (async () => {
              try {
                ctx.clearError();
                await revokeServiceAccountKey(account.id, keyId.trim());
                ctx.showSuccess(`已吊销密钥 ${keyId.trim()}`);
              } catch (error) {
                ctx.showError(errorMessage(error));
              }
            })();
          }),
          actionButton('停用服务账号', () => {
            if (!window.confirm(`确认停用服务账号「${account.name}」？停用后该账号下全部密钥立即失效。`)) {
              return;
            }
            void (async () => {
              try {
                ctx.clearError();
                await deactivateServiceAccount(account.id);
                ctx.showSuccess(`已停用服务账号「${account.name}」`);
                await renderServiceAccountsTab(ctx);
              } catch (error) {
                ctx.showError(errorMessage(error));
              }
            })();
          }, 'danger'),
        );
      }
      card.append(info, status, actions);
      list.append(card);
    }
  }
  fragment.append(list);
  ctx.body.replaceChildren(fragment);
}
