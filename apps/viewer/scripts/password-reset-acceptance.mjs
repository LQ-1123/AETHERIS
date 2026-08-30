import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const baseUrl = process.env.VIEWER_URL ?? 'http://127.0.0.1:5173';
const executablePath = process.env.PLAYWRIGHT_EXECUTABLE_PATH
  ?? '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge';
const outputDirectory = process.env.VISUAL_OUTPUT_DIR
  ?? new URL('../../../temp/password-reset-acceptance/', import.meta.url).pathname;
await mkdir(outputDirectory, { recursive: true });

const browser = await chromium.launch({ executablePath, headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
page.setDefaultTimeout(8_000);
const pageErrors = [];
page.on('pageerror', (error) => pageErrors.push(error.message));
page.on('console', (message) => {
  if (message.type() === 'error') pageErrors.push(message.text());
});
page.on('dialog', (dialog) => dialog.accept());

try {
  await page.goto(baseUrl, { waitUntil: 'networkidle' });
  await page.fill('#server-url', 'https://127.0.0.1:8443');
  await page.fill('#login-username', 'doctor.li');
  await page.click('#forgot-password-btn');
  await page.fill('#password-reset-password', 'correct horse battery staple');
  await page.fill('#password-reset-confirm', 'correct horse battery staple');
  assert.equal(await page.locator('#password-reset-dialog').isVisible(), true);
  assert.equal(
    await page.locator('#password-reset-dialog').getByText('管理员无法查看密码内容。').isVisible(),
    true,
  );
  await page.screenshot({ path: `${outputDirectory}/forgot-password-request.png` });

  await page.click('#password-reset-submit');
  await page.locator('#login-notice').waitFor({ state: 'visible' });
  const requestCall = await page.evaluate(() => window.__passwordResetAcceptance?.calls
    .find((call) => call.command === 'request_password_reset'));
  assert.equal(requestCall?.args.username, 'doctor.li');
  assert.equal(requestCall?.args.newPassword, 'correct horse battery staple');
  await page.screenshot({ path: `${outputDirectory}/password-reset-submitted.png` });

  // 管理员首次登录、不打开任何检查时，管理控制台入口必须立即出现。
  if (await page.locator('#ca-cert-path').isEnabled()) {
    await page.fill('#ca-cert-path', '/tmp/acceptance-ca.pem');
  }
  await page.fill('#login-username', 'admin.wang');
  await page.fill('#login-password', 'admin-password-secure-2026');
  await page.click('#login-btn');
  await page.locator('#login-screen').waitFor({ state: 'hidden' });
  await page.click('#more-menu-button');
  assert.equal(await page.locator('#admin-console-btn').isVisible(), true);
  const openedSeriesBeforeMenu = await page.evaluate(() => window.__passwordResetAcceptance?.calls
    .some((call) => call.command === 'open_remote_series'));
  assert.equal(openedSeriesBeforeMenu, false, '验证入口显示前不应打开任何检查');
  await page.screenshot({ path: `${outputDirectory}/admin-first-login-menu.png` });
  await page.click('#admin-console-btn');
  await page.click('[data-admin-tab="accounts"]');
  await page.locator('.admin-account-row').first().waitFor();
  assert.equal(await page.getByText('重置密码', { exact: true }).count(), 0,
    '管理员账号列表不应再出现直接重置密码入口');

  await page.click('[data-admin-tab="password-resets"]');
  await page.getByText('批准重置', { exact: true }).waitFor();
  assert.equal(await page.getByText('李医生', { exact: true }).isVisible(), true);
  assert.equal(await page.getByText('管理员只能批准或拒绝，无法查看或修改密码内容。').isVisible(), true);
  await page.screenshot({ path: `${outputDirectory}/admin-password-reset-review.png` });

  await page.getByText('批准重置', { exact: true }).click();
  await page.getByText('暂无待审核的密码重置申请。').waitFor();
  const reviewCall = await page.evaluate(() => window.__passwordResetAcceptance?.calls
    .find((call) => call.command === 'review_password_reset_request'));
  assert.equal(reviewCall?.args.requestId, 17);
  assert.equal(reviewCall?.args.approve, true);
  await page.screenshot({ path: `${outputDirectory}/admin-password-reset-approved.png` });

  await page.click('[data-admin-tab="settings"]');
  await page.getByText('报告审核闭环', { exact: true }).waitFor();
  const reviewSwitch = page.getByRole('switch', { name: '启用报告审核闭环' });
  assert.equal(await reviewSwitch.isChecked(), false);
  await page.screenshot({ path: `${outputDirectory}/institution-review-disabled.png` });
  await page.locator('.admin-switch').click();
  await page.getByText('报告审核闭环已开启，新流程即时生效。').waitFor();
  assert.equal(await reviewSwitch.isChecked(), true);
  const settingCall = await page.evaluate(() => window.__passwordResetAcceptance?.calls
    .find((call) => call.command === 'update_institution_settings'));
  assert.equal(settingCall?.args.reviewRequired, true);
  await page.screenshot({ path: `${outputDirectory}/institution-review-enabled.png` });

  const llmToggle = page.getByLabel('启用机构 LLM');
  await llmToggle.check();
  await page.getByLabel('LLM Base URL').fill('https://api.example.test/v1');
  await page.getByLabel('LLM 模型').fill('example-model');
  await page.getByLabel('LLM API key').fill('acceptance-secret-key');
  await page.getByRole('button', { name: '保存 LLM 配置', exact: true }).click();
  await page.getByText('LLM 配置已保存，医生报告窗口将立即使用。').waitFor();
  const llmCall = await page.evaluate(() => window.__passwordResetAcceptance?.calls
    .find((call) => call.command === 'update_institution_settings' && Boolean(call.args.llm)));
  assert.equal(llmCall?.args.llm.base_url, 'https://api.example.test/v1');
  assert.equal(llmCall?.args.llm.model, 'example-model');
  assert.equal(llmCall?.args.llm.api_key, 'acceptance-secret-key');
  await page.screenshot({ path: `${outputDirectory}/institution-llm-configured.png` });

  await page.click('[data-admin-tab="peers"]');
  await page.getByText('OBS_PACS', { exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: '采纳为设备' }).count(), 1);
  await page.screenshot({ path: `${outputDirectory}/admin-observed-peers.png` });
  await page.getByRole('button', { name: '采纳为设备' }).click();
  await page.getByText('已采纳 OBS_PACS，设备进入“待批准”状态。').waitFor();
  await page.screenshot({ path: `${outputDirectory}/admin-observed-peer-adopted.png` });

  await page.click('[data-admin-tab="routes"]');
  await page.getByText('院内归档', { exact: true }).waitFor();
  assert.ok(await page.getByText('未关联', { exact: true }).count() >= 1);
  await page.screenshot({ path: `${outputDirectory}/admin-router-links.png` });

  const routeDevice = page.locator('select[name="device_id"]');
  await routeDevice.selectOption('00000000-0000-4000-8000-000000000603');
  assert.equal(await page.getByLabel('Host').inputValue(), '10.0.0.7');
  assert.equal(await page.getByLabel('Called AE').inputValue(), 'CTROOM1');
  assert.equal(await page.getByLabel('Calling AE').inputValue(), 'REMOTE_PACS');
  await page.locator('.admin-route-form input[name="name"]').fill('CT 自动归档');
  await page.getByRole('button', { name: '创建目的地', exact: true }).click();
  await page.getByText('CT 自动归档', { exact: true }).waitFor();
  const createRouteCall = await page.evaluate(() => window.__passwordResetAcceptance?.calls
    .find((call) => call.command === 'router_write' && call.args.path === 'destinations'));
  assert.equal(createRouteCall?.args.body.host, '10.0.0.7');
  assert.equal(createRouteCall?.args.body.called_ae_title, 'CTROOM1');
  assert.equal(createRouteCall?.args.body.calling_ae_title, 'REMOTE_PACS');
  assert.equal(createRouteCall?.args.body.device_id, '00000000-0000-4000-8000-000000000603');
  await page.screenshot({ path: `${outputDirectory}/admin-router-created-from-device.png` });

  const existingRoute = page.locator('.admin-route-row').filter({ hasText: '院内归档' });
  await existingRoute.locator('select').selectOption('00000000-0000-4000-8000-000000000603');
  await existingRoute.getByRole('button', { name: '保存关联', exact: true }).click();
  await page.getByText('关联设备：已批准 CT', { exact: false }).first().waitFor();
  const linkRouteCall = await page.evaluate(() => window.__passwordResetAcceptance?.calls
    .find((call) => call.command === 'router_write' && String(call.args.path).includes('000000000602')));
  assert.equal(linkRouteCall?.args.body.device_id, '00000000-0000-4000-8000-000000000603');
  assert.equal(linkRouteCall?.args.body.host, undefined);
  assert.equal(linkRouteCall?.args.body.called_ae_title, undefined);

  // Router 健康检查即使长时间不返回，也不得占用管理员工作台的全局导航锁。
  await page.evaluate(() => { window.__passwordResetAcceptance.hangRouterTest = true; });
  await page.click('[data-admin-tab="router-monitor"]');
  await page.waitForFunction(() => window.__passwordResetAcceptance.calls.some((call) => (
    call.command === 'router_write' && String(call.args.path).endsWith('/test')
  )));
  await page.click('[data-admin-tab="overview"]');
  await page.locator('.admin-overview-metrics').waitFor({ state: 'visible', timeout: 2_000 });
  assert.equal(await page.getByRole('heading', { name: '运行概览', exact: true }).isVisible(), true);
  assert.equal(await page.locator('[data-admin-tab="overview"]').getAttribute('aria-current'), 'page');
  await page.screenshot({ path: `${outputDirectory}/admin-router-navigation-unblocked.png` });

  const metrics = await page.evaluate(() => ({
    viewportWidth: window.innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
    dialogWidth: document.getElementById('admin-console-dialog').getBoundingClientRect().width,
  }));
  assert.equal(metrics.scrollWidth <= metrics.viewportWidth, true, '页面不得横向溢出');
  assert.equal(metrics.dialogWidth < metrics.viewportWidth, true, '审核对话框应位于视口内');

  // 独立管理员窗口必须能够脱离 Viewer 初始化，并且每个左侧栏目都能切换到右侧详情。
  const adminPage = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  adminPage.setDefaultTimeout(8_000);
  adminPage.on('pageerror', (error) => pageErrors.push(`admin: ${error.message}`));
  adminPage.on('console', (message) => {
    if (message.type() === 'error') pageErrors.push(`admin: ${message.text()}`);
  });
  const adminUrl = new URL(baseUrl);
  adminUrl.searchParams.set('mode', 'admin');
  await adminPage.goto(adminUrl.toString(), { waitUntil: 'networkidle' });
  await adminPage.locator('.admin-overview-metrics').waitFor();
  assert.equal(await adminPage.locator('#app-shell').isVisible(), false, '独立管理员窗口不得显示阅片器');
  assert.equal(await adminPage.locator('#admin-console-close').count(), 0, '管理员工作台不应保留模态框关闭叉');
  assert.equal(await adminPage.locator('#admin-console-dialog').getAttribute('open'), '');

  const adminTabs = [
    ['devices', '设备管理', '已批准 CT'],
    ['retrieval', '外部 PACS', '启用检索'],
    ['peers', '观测对端', 'OBS_PACS'],
    ['routes', 'Router 目的地', '院内归档'],
    ['transform-tasks', '转换任务', '修正检查描述与申请单一致'],
    ['router-monitor', 'Router 运行监控', '在线站点'],
    ['lifecycle', '生命周期管理', '热存储'],
    ['accounts', '账号管理', '王管理员'],
    ['password-resets', '密码重置审核', '李医生'],
    ['grants', '用户授权', '李医生'],
    ['workload', '工作量', '导出 CSV'],
    ['settings', '机构设置', '报告审核闭环'],
    ['overview', '运行概览', '需要关注'],
  ];
  for (const [tab, heading, detail] of adminTabs) {
    const navigation = adminPage.locator(`[data-admin-tab="${tab}"]`);
    await navigation.click();
    await adminPage.getByRole('heading', { name: heading, exact: true }).waitFor();
    await adminPage.getByText(detail, { exact: false }).first().waitFor();
    assert.equal(await navigation.getAttribute('aria-current'), 'page', `${heading} 导航应处于当前状态`);
    assert.equal(await adminPage.locator('#admin-console-error').isVisible(), false, `${heading} 不应显示错误`);
    await adminPage.screenshot({ path: `${outputDirectory}/admin-tab-${tab}.png` });
  }
  await adminPage.screenshot({ path: `${outputDirectory}/admin-workbench-final.png` });

  await adminPage.setViewportSize({ width: 980, height: 720 });
  const narrowMetrics = await adminPage.evaluate(() => ({
    viewportWidth: window.innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
    sidebarWidth: document.querySelector('.admin-workbench-sidebar').getBoundingClientRect().width,
    contentWidth: document.querySelector('.admin-workbench-main').getBoundingClientRect().width,
  }));
  assert.equal(narrowMetrics.scrollWidth <= narrowMetrics.viewportWidth, true, '窄管理员窗口不得横向溢出');
  assert.ok(narrowMetrics.sidebarWidth > 0 && narrowMetrics.contentWidth > 0, '功能区和详情区必须同时可见');
  await adminPage.screenshot({ path: `${outputDirectory}/admin-workbench-narrow.png` });
  await adminPage.close();

  assert.deepEqual(pageErrors, []);
  console.log(JSON.stringify({ result: 'passed', outputDirectory, metrics, narrowMetrics, pageErrors }, null, 2));
} finally {
  await browser.close();
}
