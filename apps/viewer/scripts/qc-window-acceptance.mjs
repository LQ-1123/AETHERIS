import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const baseUrl = process.env.VIEWER_URL ?? 'http://127.0.0.1:5173';
const executablePath = process.env.PLAYWRIGHT_EXECUTABLE_PATH
  ?? '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge';
const outputDirectory = process.env.VISUAL_OUTPUT_DIR
  ?? new URL('../../../temp/qc-acceptance/', import.meta.url).pathname;
await mkdir(outputDirectory, { recursive: true });

const browser = await chromium.launch({ executablePath, headless: true });
const page = await browser.newPage({ viewport: { width: 1180, height: 760 } });
const pageErrors = [];
page.on('pageerror', (error) => pageErrors.push(error.message));

const rows = [
  {
    patient: '张某 · P-20260820-001', study: '1.2.826.0.1.3680043.9.7951.1001', modality: 'CT',
    counts: '2 / 184', status: 'qc_pending', detail: '待技师检查来源和完整性', actor: '--',
  },
  {
    patient: '李某 · P-20260820-002', study: '1.2.826.0.1.3680043.9.7951.1002', modality: 'MR',
    counts: '3 / 412', status: 'qc_failed', detail: 'motion：运动伪影，要求补传', actor: '赵技师',
  },
  {
    patient: '王某 · P-20260820-003', study: '1.2.826.0.1.3680043.9.7951.1003', modality: 'CT/MR',
    counts: '4 / 796', status: 'needs_manual_review', detail: 'patient_mismatch：患者信息待人工核对', actor: '系统：影像入库',
  },
];

try {
  await page.goto(`${baseUrl}/?mode=qc`, { waitUntil: 'networkidle' });
  await page.evaluate((items) => {
    const root = document.getElementById('qc-window-root');
    if (!root) throw new Error('missing QC root');
    root.hidden = false;
    const body = document.getElementById('qc-body');
    body.replaceChildren();
    const statusLabels = {
      qc_pending: '待质控',
      qc_failed: '质控失败',
      needs_manual_review: '需人工处理',
    };
    const fieldLabels = ['患者', 'Study UID', '模态', '序列/实例', '状态', '异常与备注', '处理人'];
    for (const item of items) {
      const row = document.createElement('tr');
      for (const [index, value] of [item.patient, item.study, item.modality, item.counts, statusLabels[item.status], item.detail, item.actor].entries()) {
        const cell = document.createElement('td');
        cell.dataset.label = fieldLabels[index];
        cell.textContent = value;
        row.append(cell);
      }
      const actions = document.createElement('td');
      actions.dataset.label = '操作';
      actions.className = 'qc-actions';
      const action = document.createElement('button');
      action.type = 'button';
      action.className = 'command-button';
      action.textContent = item.status === 'qc_pending' ? '通过' : '转人工';
      actions.append(action);
      row.append(actions);
      body.append(row);
    }
    document.getElementById('qc-status').textContent = `共 ${items.length} 项`;
  }, rows);

  assert.equal(await page.locator('#app-shell').evaluate((node) => getComputedStyle(node).display), 'none');
  assert.equal(await page.locator('#qc-window-root').isVisible(), true);
  assert.equal(await page.locator('#qc-body tr').count(), rows.length);
  assert.equal(await page.locator('#qc-body').innerText().then((text) => text.includes('质控失败')), true);
  assert.equal(await page.locator('#qc-body').innerText().then((text) => text.includes('运动伪影，要求补传')), true);
  assert.equal(await page.locator('#qc-body button').count(), rows.length);
  await page.screenshot({ path: `${outputDirectory}/qc-queue-desktop.png`, fullPage: true });

  await page.setViewportSize({ width: 640, height: 760 });
  const narrow = await page.evaluate(() => ({
    viewportWidth: window.innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
    scrollHeight: document.documentElement.scrollHeight,
    rootWidth: document.getElementById('qc-window-root').getBoundingClientRect().width,
    bodyHeight: document.getElementById('qc-body').getBoundingClientRect().height,
    rowHeights: [...document.querySelectorAll('#qc-body tr')].map((row) => row.getBoundingClientRect().height),
  }));
  assert.equal(narrow.scrollWidth <= narrow.viewportWidth, true, '质控窗口不得横向溢出');
  assert.equal(narrow.rootWidth <= narrow.viewportWidth, true, '窄视口应容纳质控窗口');
  await page.screenshot({ path: `${outputDirectory}/qc-queue-mobile.png`, fullPage: true });
  console.log(JSON.stringify({ result: 'passed', outputDirectory, rows: rows.length, narrow, pageErrors }, null, 2));
} finally {
  await browser.close();
}
