import {
  getInstitutionSettings,
  getLocalDicomNode,
  testInstitutionLlm,
  updateInstitutionSettings,
} from '../api';
import type { LocalDicomNode } from '../types';
import {
  accountInput,
  actionButton,
  checkboxLabel,
  errorMessage,
  labelled,
  renderLoading,
  type AdminTabContext,
} from './context';

export async function renderSettingsTab(ctx: AdminTabContext): Promise<void> {
  const generation = ctx.nextRenderGeneration();
  renderLoading(ctx.body, '正在加载机构设置与本机节点信息...');
  const [settings, localNode] = await Promise.all([
    getInstitutionSettings(),
    getLocalDicomNode().catch(() => null as LocalDicomNode | null),
  ]);
  if (!ctx.isCurrent(generation, 'settings')) return;

  const fragment = document.createDocumentFragment();

  const nodeCard = document.createElement('section');
  nodeCard.className = 'admin-overview-panel admin-local-node-card';
  nodeCard.innerHTML = localNode
    ? `
      <div class="admin-panel-heading">
        <div><span class="admin-eyebrow">本机 DIMSE 节点（只读）</span><h3>设备站与外院配置本系统时请填写以下参数</h3></div>
        <span class="admin-status" data-status="active">运行中</span>
      </div>
      <div class="admin-local-node-grid">
        <div><span>Called AE Title</span><strong>${localNode.ae_title}</strong></div>
        <div><span>监听地址</span><strong>${localNode.listen_host}</strong></div>
        <div><span>DICOM 端口</span><strong>${localNode.listen_port}</strong></div>
      </div>
    `
    : '<p class="empty-hint">暂未获取到本机 DIMSE 节点信息。</p>';
  fragment.append(nodeCard);

  const form = document.createElement('form');
  form.className = 'admin-settings-form';

  const reviewToggle = document.createElement('input');
  reviewToggle.id = 'admin-review-required';
  reviewToggle.type = 'checkbox';
  reviewToggle.checked = settings.review_required;
  const reviewField = checkboxLabel('开启报告二次审核闭环（普通医生提交后需复核才能最终签发）', reviewToggle);

  const llmEnabled = document.createElement('input');
  llmEnabled.id = 'admin-llm-enabled';
  llmEnabled.type = 'checkbox';
  llmEnabled.checked = settings.llm.enabled;
  const llmEnabledField = checkboxLabel('启用报告语言助手（LLM 整理文本与语法检查）', llmEnabled);

  const providerSelect = document.createElement('select');
  providerSelect.id = 'admin-llm-provider';
  for (const [value, label] of [
    ['openai_compatible', 'OpenAI 兼容接口（含内网 Ollama / vLLM）'],
    ['disabled', '停用'],
  ]) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = label;
    option.selected = value === settings.llm.provider;
    providerSelect.append(option);
  }
  const baseUrlInput = accountInput('接口地址（Base URL）', 'https://api.openai.com/v1', 'url');
  baseUrlInput.input.id = 'admin-llm-base-url';
  baseUrlInput.input.value = settings.llm.base_url ?? '';
  baseUrlInput.input.required = false;

  const modelInput = accountInput('模型名', 'gpt-4o-mini', 'text');
  modelInput.input.id = 'admin-llm-model';
  modelInput.input.value = settings.llm.model ?? '';
  modelInput.input.required = false;

  const apiKeyInput = accountInput(
    settings.llm.api_key_configured
      ? `API Key（已配置 ${settings.llm.api_key_hint ?? ''}，留空保持不变）`
      : 'API Key',
    'sk-...',
    'password',
  );
  apiKeyInput.input.id = 'admin-llm-api-key';
  apiKeyInput.input.required = false;

  const clearApiKey = document.createElement('input');
  clearApiKey.id = 'admin-llm-clear-key';
  clearApiKey.type = 'checkbox';
  const clearKeyField = checkboxLabel('清空已保存的 API Key', clearApiKey);

  const testResultBanner = document.createElement('p');
  testResultBanner.className = 'admin-llm-test-result';
  testResultBanner.hidden = true;

  const buildLlmPayload = () => ({
    enabled: llmEnabled.checked,
    provider: providerSelect.value,
    base_url: baseUrlInput.input.value.trim() || null,
    model: modelInput.input.value.trim() || null,
    ...(apiKeyInput.input.value.trim() ? { api_key: apiKeyInput.input.value.trim() } : {}),
    ...(clearApiKey.checked ? { clear_api_key: true } : {}),
  });

  const testBtn = actionButton('测试连接', () => {
    void (async () => {
      try {
        ctx.clearError();
        testBtn.disabled = true;
        testResultBanner.hidden = false;
        testResultBanner.dataset.ok = 'pending';
        testResultBanner.textContent = '正在探测 LLM 服务连通性...';
        const result = await testInstitutionLlm(buildLlmPayload());
        testResultBanner.dataset.ok = result.ok ? 'true' : 'false';
        testResultBanner.textContent = `${result.ok ? '连通成功' : '连通失败'}（${result.model} · ${result.latency_ms} ms）：${result.message}`;
      } catch (error) {
        testResultBanner.dataset.ok = 'false';
        testResultBanner.textContent = `测试失败：${errorMessage(error)}`;
      } finally {
        testBtn.disabled = false;
      }
    })();
  });

  const submit = document.createElement('button');
  submit.type = 'submit';
  submit.className = 'command-button primary';
  submit.textContent = '保存设置';

  const actionsBar = document.createElement('div');
  actionsBar.className = 'admin-settings-actions';
  actionsBar.append(testBtn, submit);

  form.append(
    reviewField,
    llmEnabledField,
    labelled('LLM 提供方', providerSelect),
    baseUrlInput.label,
    modelInput.label,
    apiKeyInput.label,
    clearKeyField,
    testResultBanner,
    actionsBar,
  );

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void (async () => {
      try {
        ctx.clearError();
        await updateInstitutionSettings(reviewToggle.checked, buildLlmPayload());
        ctx.showSuccess('已保存机构设置');
        await renderSettingsTab(ctx);
      } catch (error) {
        ctx.showError(errorMessage(error));
      }
    })();
  });

  fragment.append(form);
  ctx.body.replaceChildren(fragment);
}
