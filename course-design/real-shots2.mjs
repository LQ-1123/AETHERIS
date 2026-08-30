/** doctor 视角补充截图：2D/MPR/VR、报告撰写、报告审核、申请单 */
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
  page.setDefaultTimeout(20000);
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  return page;
}
async function login(page, user) {
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.fill('#server-url', SERVER);
  await page.fill('#login-username', user);
  await page.fill('#login-password', PW);
  await page.click('#login-btn');
  await page.locator('#queue-body tr').first().waitFor({ state: 'visible' });
}
/* 双击某行尝试打开检查；返回是否 MPR 按钮已启用（序列加载成功） */
async function tryOpen(page, row) {
  await row.dblclick();
  try {
    await page.locator('button[data-view-mode="mpr"]:not([disabled])').waitFor({ state: 'visible', timeout: 12000 });
    await page.waitForTimeout(4000);
    return true;
  } catch {
    return false;
  }
}

/* ---------- 2D / MPR / VR：找第一个能打开的检查 ---------- */
{
  const page = await newPage();
  await login(page, 'doctor');
  const rows = page.locator('#queue-body tr');
  const n = await rows.count();
  let opened = -1;
  for (let i = 0; i < n; i++) {
    if (await tryOpen(page, rows.nth(i))) { opened = i; break; }
  }
  console.log('opened row', opened);
  if (opened >= 0) {
    await page.screenshot({ path: `${OUT}/04-03b-2d.png` });
    await page.locator('button[data-view-mode="mpr"]').click();
    await page.waitForTimeout(7000);
    await page.screenshot({ path: `${OUT}/04-03-mpr.png` });
    console.log('03 mpr ok');
    await page.locator('button[data-view-mode="vr"]').click();
    await page.waitForTimeout(9000);
    await page.screenshot({ path: `${OUT}/04-04-vr.png` });
    console.log('04 vr ok');
  }
  await page.close();
}

/* ---------- 报告撰写（待书写行 → 报告窗口 popup） ---------- */
{
  const page = await newPage();
  await login(page, 'doctor');
  const rows = page.locator('#queue-body tr');
  const n = await rows.count();
  for (let i = 0; i < n; i++) {
    const text = await rows.nth(i).innerText();
    if (/待书写/.test(text)) {
      if (!(await tryOpen(page, rows.nth(i)))) continue;
      const [rw] = await Promise.all([
        page.waitForEvent('popup', { timeout: 15000 }).catch(() => null),
        page.click('#report-panel-btn'),
      ]);
      const target = rw || page;
      await target.waitForTimeout(4500);
      await target.screenshot({ path: `${OUT}/04-06-report-author.png` });
      console.log('06 report author ok, popup=', !!rw, 'row', i);
      if (rw) await rw.close();
      break;
    }
  }
  await page.close();
}

/* ---------- 报告审核（审核中行 → 查看审核按钮） ---------- */
{
  const page = await newPage();
  await login(page, 'doctor');
  const rows = page.locator('#queue-body tr');
  const n = await rows.count();
  for (let i = 0; i < n; i++) {
    const text = await rows.nth(i).innerText();
    if (/审核中/.test(text)) {
      const reviewBtn = rows.nth(i).getByRole('button', { name: '查看审核' });
      if (await reviewBtn.count()) {
        const [rw] = await Promise.all([
          page.waitForEvent('popup', { timeout: 15000 }).catch(() => null),
          reviewBtn.click(),
        ]);
        const target = rw || page;
        await target.waitForTimeout(4500);
        await target.screenshot({ path: `${OUT}/04-07-report-review.png` });
        console.log('07 report review ok, popup=', !!rw);
        if (rw) await rw.close();
      } else {
        console.log('no 查看审核 button on row', i);
      }
      break;
    }
  }
  await page.close();
}

/* ---------- 检查申请单 ---------- */
{
  const page = await newPage();
  await login(page, 'doctor');
  await page.click('#exam-request-btn');
  await page.waitForTimeout(1800);
  await page.screenshot({ path: `${OUT}/04-09-exam-list.png` });
  const newBtn = page.locator('#exam-request-editor-open, button:has-text("新建申请单")').first();
  if (await newBtn.count()) {
    await newBtn.click();
    await page.waitForTimeout(1000);
    await page.screenshot({ path: `${OUT}/04-09b-exam-form.png` });
  }
  console.log('09 exam ok');
  await page.close();
}

console.log('ERRORS:', errors.length ? errors.slice(0, 8) : 'none');
await browser.close();
