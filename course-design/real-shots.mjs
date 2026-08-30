/**
 * 真实数据截图脚本：viewer / doctor 账户登录 18443 开发栈，逐工作流截图。
 * 产出 → course-design/figures/real/*.png
 */
import { mkdir } from 'node:fs/promises';
import { chromium } from '/Users/sunyulin/Documents/vscode/remote_pacs/apps/viewer/node_modules/playwright-core/index.mjs';

const BASE = 'http://localhost:5173';
const SERVER = 'https://127.0.0.1:18443';
const PW = 'Correct-Horse-2026';
const OUT = '/Users/sunyulin/Documents/vscode/remote_pacs/course-design/figures/real';
await mkdir(OUT, { recursive: true });

const browser = await chromium.launch({
  executablePath: '/Users/sunyulin/Library/Caches/ms-playwright/chromium-1234/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  headless: true,
  args: ['--ignore-certificate-errors', '--enable-webgl', '--use-angle=swiftshader', '--ignore-gpu-blocklist'],
});

const errors = [];
async function newPage(w = 1440, h = 900) {
  const page = await browser.newPage({ viewport: { width: w, height: h } });
  page.setDefaultTimeout(30000);
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
  return page;
}

async function login(page, user) {
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.fill('#server-url', SERVER);
  await page.fill('#login-username', user);
  await page.fill('#login-password', PW);
  await page.click('#login-btn');
  await page.locator('#queue-page').waitFor({ state: 'visible' });
  await page.locator('#queue-body tr').first().waitFor({ state: 'visible' });
}

/* ---------- 1. 登录页（图4-1） ---------- */
{
  const page = await newPage();
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.locator('#login-form').waitFor({ state: 'visible' });
  await page.screenshot({ path: `${OUT}/04-01-login.png` });
  await page.close();
  console.log('01 login ok');
}

/* ---------- 2. viewer：工作列表（图4-2）+ 管理台（图4-10/4-11）+ 质控（图4-8） ---------- */
{
  const page = await newPage();
  await login(page, 'viewer');
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${OUT}/04-02-worklist.png`, fullPage: false });
  console.log('02 worklist ok');

  // 管理台：more 菜单 → admin console（浏览器下弹出 ?mode=admin 独立窗口）
  await page.click('#more-menu-button');
  await page.locator('#admin-console-btn').waitFor({ state: 'visible' });
  const [admin] = await Promise.all([
    page.waitForEvent('popup', { timeout: 20000 }).catch(() => null),
    page.click('#admin-console-btn'),
  ]);
  if (admin) {
    await admin.waitForLoadState('networkidle');
    await admin.locator('.admin-overview-metrics, #admin-console-dialog[open]').first().waitFor({ state: 'visible' });
    await admin.waitForTimeout(2000);
    await admin.screenshot({ path: `${OUT}/04-10-admin-overview.png` });
    const retrievalTab = admin.locator('[data-admin-tab="retrieval"]');
    if (await retrievalTab.count()) {
      await retrievalTab.click();
      await admin.waitForTimeout(1500);
      await admin.screenshot({ path: `${OUT}/04-11-admin-retrieval.png` });
    }
    console.log('10/11 admin ok (popup)');
    await admin.close();
  } else {
    // 后备：对话框模式
    await page.locator('#admin-console-dialog').waitFor({ state: 'visible' });
    await page.waitForTimeout(1500);
    await page.screenshot({ path: `${OUT}/04-10-admin-overview.png` });
    console.log('10 admin ok (dialog)');
  }

  // 质控工作台（浏览器下同样可能弹独立窗口）
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  const [qcPop] = await Promise.all([
    page.waitForEvent('popup', { timeout: 15000 }).catch(() => null),
    page.click('#qc-btn'),
  ]);
  const qcTarget = qcPop || page;
  await qcTarget.waitForTimeout(2500);
  await qcTarget.screenshot({ path: `${OUT}/04-08-qc.png` });
  console.log('08 qc ok, popup=', !!qcPop);
  if (qcPop) await qcPop.close();
  await page.close();
}

/* ---------- 3. doctor：打开检查 → 2D / MPR / VR / 报告 / 申请单 ---------- */
{
  const page = await newPage();
  await login(page, 'doctor');

  // 双击第一行（pending CT 头颅，序列多）打开阅片
  const row = page.locator('#queue-body tr').first();
  await row.dblclick();
  // 等序列帧加载：等 2D canvas 有内容
  await page.waitForTimeout(6000);
  await page.screenshot({ path: `${OUT}/tmp-2d.png` });

  // MPR
  await page.locator('button[data-view-mode="mpr"]').click();
  await page.waitForTimeout(6000);
  await page.screenshot({ path: `${OUT}/04-03-mpr.png` });
  console.log('03 mpr ok');

  // VR
  await page.locator('button[data-view-mode="vr"]').click();
  await page.waitForTimeout(8000);
  await page.screenshot({ path: `${OUT}/04-04-vr.png` });
  console.log('04 vr ok');

  await page.close();
}

/* ---------- 4. doctor：报告窗口（撰写 + 审核） ---------- */
{
  const page = await newPage();
  await login(page, 'doctor');
  // 打开 pending 报告的检查（第 2 行：鲁会兰 CT pending）
  const rows = page.locator('#queue-body tr');
  const n = await rows.count();
  let opened = false;
  for (let i = 0; i < n; i++) {
    const text = await rows.nth(i).innerText();
    if (/pending|待书写|待写/.test(text)) {
      await rows.nth(i).dblclick();
      opened = true;
      break;
    }
  }
  console.log('opened pending row:', opened);
  await page.waitForTimeout(5000);
  // 打开报告面板/窗口
  if (await page.locator('#report-panel-btn').count()) {
    const [rw] = await Promise.all([
      page.waitForEvent('popup', { timeout: 15000 }).catch(() => null),
      page.click('#report-panel-btn'),
    ]);
    const target = rw || page;
    await target.waitForTimeout(4000);
    await target.screenshot({ path: `${OUT}/04-06-report-author.png` });
    console.log('06 report author ok, popup=', !!rw);
    if (rw) await rw.close();
  }
  await page.close();
}

/* ---------- 5. doctor：审核中报告（under_review 行） ---------- */
{
  const page = await newPage();
  await login(page, 'doctor');
  const rows = page.locator('#queue-body tr');
  const n = await rows.count();
  for (let i = 0; i < n; i++) {
    const text = await rows.nth(i).innerText();
    if (/under_review|审核中/.test(text)) {
      await rows.nth(i).dblclick();
      await page.waitForTimeout(5000);
      const [rw] = await Promise.all([
        page.waitForEvent('popup', { timeout: 15000 }).catch(() => null),
        page.click('#report-panel-btn'),
      ]);
      const target = rw || page;
      await target.waitForTimeout(4000);
      await target.screenshot({ path: `${OUT}/04-07-report-review.png` });
      console.log('07 report review ok, popup=', !!rw);
      if (rw) await rw.close();
      break;
    }
  }
  await page.close();
}

/* ---------- 6. doctor：检查申请单 ---------- */
{
  const page = await newPage();
  await login(page, 'doctor');
  await page.click('#exam-request-btn');
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `${OUT}/04-09-exam-list.png` });
  // 新建申请单表单
  const newBtn = page.locator('#exam-request-editor-open, button:has-text("新建申请单"), button:has-text("开申请单")').first();
  if (await newBtn.count()) {
    await newBtn.click();
    await page.waitForTimeout(800);
    await page.screenshot({ path: `${OUT}/04-09b-exam-form.png` });
  }
  console.log('09 exam ok');
  await page.close();
}

console.log('ERRORS:', errors.length ? errors.slice(0, 10) : 'none');
await browser.close();
