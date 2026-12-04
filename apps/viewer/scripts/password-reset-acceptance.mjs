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
  assert.equal(await page.locator('#admin-console-close').isVisible(), true, 'Web 弹窗模式下应显示关闭按钮');
  await page.click('[data-admin-tab="accounts"]');
  await page.locator('.admin-account-row').first().waitFor();
  assert.equal(await page.getByText('重置密码', { exact: true }).count(), 0,
    '管理员账号列表不应再出现直接重置密码入口');
  const accountRowWrapOk = await page.evaluate(() => {
    const controls = document.querySelector('.admin-account-row .admin-account-controls');
    if (!controls) return false;
    const children = Array.from(controls.children);
    const tops = children.map((el) => Math.round(el.getBoundingClientRect().top));
    return Math.max(...tops) - Math.min(...tops) <= 12;
  });
  assert.equal(accountRowWrapOk, true, '桌面视口下账号行 5 列控件应保持同一水平行');

  await page.click('[data-admin-tab="password-resets"]');
  await page.getByRole('button', { name: '批准', exact: true }).first().waitFor();
  assert.equal(await page.getByText('李医生', { exact: true }).isVisible(), true);
  assert.equal(await page.getByText('管理员全程不接触密码原文', { exact: false }).isVisible(), true);
  await page.screenshot({ path: `${outputDirectory}/admin-password-reset-review.png` });

  await page.getByRole('button', { name: '批准', exact: true }).first().click();
  await page.getByText('暂无待处理的密码重置申请。').waitFor();
  const reviewCall = await page.evaluate(() => window.__passwordResetAcceptance?.calls
    .find((call) => call.command === 'review_password_reset_request'));
  assert.equal(reviewCall?.args.requestId, 17);
  assert.equal(reviewCall?.args.approve, true);
  await page.screenshot({ path: `${outputDirectory}/admin-password-reset-approved.png` });

  await page.click('[data-admin-tab="settings"]');
  await page.getByText('开启报告二次审核闭环', { exact: false }).waitFor();
  const reviewToggle = page.locator('#admin-review-required');
  assert.equal(await reviewToggle.isChecked(), false);
  await page.screenshot({ path: `${outputDirectory}/institution-review-disabled.png` });
  await reviewToggle.check();
  const llmToggle = page.locator('#admin-llm-enabled');
  await llmToggle.check();
  await page.locator('#admin-llm-base-url').fill('https://api.example.test/v1');
  await page.locator('#admin-llm-model').fill('example-model');
  await page.locator('#admin-llm-api-key').fill('acceptance-secret-key');
  await page.getByRole('button', { name: '保存设置', exact: true }).click();
  await page.getByText('已保存机构设置', { exact: false }).waitFor();
  const llmCall = await page.evaluate(() => window.__passwordResetAcceptance?.calls
    .find((call) => call.command === 'update_institution_settings' && Boolean(call.args.llm)));
  assert.equal(llmCall?.args.reviewRequired, true);
  assert.equal(llmCall?.args.llm.base_url, 'https://api.example.test/v1');
  assert.equal(llmCall?.args.llm.model, 'example-model');
  assert.equal(llmCall?.args.llm.api_key, 'acceptance-secret-key');
  await page.screenshot({ path: `${outputDirectory}/institution-llm-configured.png` });

  await page.click('[data-admin-tab="devices"]');
  await page.locator('.admin-subtab', { hasText: '观测对端采纳' }).click();
  await page.getByText('OBS_PACS', { exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: '采纳为设备' }).count(), 1);
  await page.screenshot({ path: `${outputDirectory}/admin-observed-peers.png` });
  await page.getByRole('button', { name: '采纳为设备' }).click();
  await page.getByText('已采纳 OBS_PACS', { exact: false }).waitFor();
  await page.screenshot({ path: `${outputDirectory}/admin-observed-peer-adopted.png` });

  await page.click('[data-admin-tab="routes"]');
  await page.getByText('院内归档', { exact: true }).waitFor();
  assert.ok(await page.getByText('未关联设备', { exact: false }).count() >= 1);
  await page.screenshot({ path: `${outputDirectory}/admin-router-links.png` });

  const routeDevice = page.locator('select[name="device_id"]');
  await routeDevice.selectOption('00000000-0000-4000-8000-000000000603');
  assert.equal(await page.locator('.admin-route-form input[name="host"]').inputValue(), '10.0.0.7');
  assert.equal(await page.locator('.admin-route-form input[name="called_ae_title"]').inputValue(), 'CTROOM1');
  assert.equal(await page.locator('.admin-route-form input[name="calling_ae_title"]').inputValue(), 'REMOTE_PACS');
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
  await existingRoute.getByRole('button', { name: '编辑', exact: true }).click();
  await page.locator('.admin-route-form select[name="device_id"]').selectOption('00000000-0000-4000-8000-000000000603');
  await page.getByRole('button', { name: '保存目的地', exact: true }).click();
  await page.getByText('关联设备：已批准 CT', { exact: false }).first().waitFor();
  const linkRouteCall = await page.evaluate(() => window.__passwordResetAcceptance?.calls
    .find((call) => call.command === 'router_write' && String(call.args.path).includes('000000000602')));
  assert.equal(linkRouteCall?.args.body.device_id, '00000000-0000-4000-8000-000000000603');

  // Router 健康检查即使长时间不返回，也不得占用管理员工作台的全局导航锁。
  await page.evaluate(() => { window.__passwordResetAcceptance.hangRouterTest = true; });
  await page.locator('.admin-subtab', { hasText: '在线拓扑监控' }).click();
  await page.waitForFunction(() => window.__passwordResetAcceptance.calls.some((call) => (
    call.command === 'router_write' && String(call.args.path).endsWith('/test')
  )));
  await page.click('[data-admin-tab="overview"]');
  await page.locator('.admin-overview-metrics').waitFor({ state: 'visible', timeout: 2_000 });
  assert.equal(await page.getByRole('heading', { name: '运维总览', exact: true }).isVisible(), true);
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
  assert.equal(await adminPage.locator('#admin-console-close').count(), 0, '管理员独立工作台不应保留模态框关闭叉');
  assert.equal(await adminPage.locator('#admin-console-dialog').getAttribute('open'), '');

  const missingIcons = await adminPage.evaluate(() => {
    const buttons = Array.from(document.querySelectorAll('[data-admin-tab]'));
    return buttons.filter((btn) => !btn.querySelector('svg')).map((btn) => btn.getAttribute('data-admin-tab'));
  });
  assert.deepEqual(missingIcons, [], '所有侧栏导航按钮都必须渲染 Lucide SVG 图标');

  const adminTabs = [
    ['devices', '设备接入', '已批准 CT'],
    ['retrieval', '外部 PACS', '查询外部检查'],
    ['routes', '出站路由', '院内归档'],
    ['accounts', '账号管理', '王管理员'],
    ['grants', '用户授权', '李医生'],
    ['password-resets', '密码重置审核', '李医生'],
    ['service-accounts', '服务账号', 'RIS-Gateway'],
    ['lifecycle', '生命周期管理', '热存储'],
    ['transform-tasks', '转换任务', '修正检查描述与申请单一致'],
    ['report-templates', '报告模板', '可视化'],
    ['workload', '工作量统计', '导出 CSV'],
    ['settings', '机构设置', '开启报告二次审核闭环'],
    ['audit-logs', '全院审计日志', 'admin.wang'],
    ['overview', '运维总览', '需要关注'],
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
