import { reviewPasswordResetRequest } from '../api';
import {
  actionButton,
  errorMessage,
  renderLoading,
  type AdminTabContext,
} from './context';
import { formatDateTime } from './helpers';

export async function renderPasswordResetsTab(ctx: AdminTabContext): Promise<void> {
  const generation = ctx.nextRenderGeneration();
  renderLoading(ctx.body, '正在加载密码重置申请...');
  const requests = await ctx.getPasswordResetRequests(true);
  if (!ctx.isCurrent(generation, 'password-resets')) return;

  const fragment = document.createDocumentFragment();
  const note = document.createElement('p');
  note.className = 'admin-helper-copy';
  note.textContent =
    '用户在登录页提交的新密码已安全加密保存；请先线下面对面/电话核验其身份，再点击批准或拒绝（管理员全程不接触密码原文）。';
  fragment.append(note);

  const list = document.createElement('div');
  list.className = 'admin-password-reset-list';
  if (requests.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'empty-hint';
    empty.textContent = '暂无待处理的密码重置申请。';
    list.append(empty);
  } else {
    for (const request of requests) {
      const card = document.createElement('article');
      card.className = 'admin-device-card admin-password-reset-card';
      card.innerHTML = `
        <div class="admin-device-info">
          <strong>${request.display_name || request.username}</strong>
          <span>@${request.username} · 申请时间 ${formatDateTime(request.requested_at)}</span>
        </div>
        <span class="admin-status" data-status="${request.status}">待批准</span>
      `;
      const actions = document.createElement('div');
      actions.className = 'admin-inline-actions';
      actions.append(
        actionButton('批准', () => {
          void (async () => {
            try {
              ctx.clearError();
              await reviewPasswordResetRequest(request.id, true);
              ctx.showSuccess(`已批准「${request.username}」的密码重置申请`);
              await ctx.refresh();
            } catch (error) {
              ctx.showError(errorMessage(error));
            }
          })();
        }, 'primary'),
        actionButton('拒绝', () => {
          void (async () => {
            try {
              ctx.clearError();
              await reviewPasswordResetRequest(request.id, false);
              ctx.showSuccess(`已拒绝「${request.username}」的密码重置申请`);
              await ctx.refresh();
            } catch (error) {
              ctx.showError(errorMessage(error));
            }
          })();
        }, 'danger'),
      );
      card.append(actions);
      list.append(card);
    }
  }
  fragment.append(list);
  ctx.body.replaceChildren(fragment);
}
