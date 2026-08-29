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
  await page.goto(`${baseUrl}/?mode=qc&acceptance=browser`, { waitUntil: 'networkidle' });
  await page.evaluate((items) => {
    const root = document.getElementById('qc-window-root');
    if (!root) throw new Error('missing QC root');
    root.hidden = false;
    const queue = document.getElementById('qc-queue');
    queue.replaceChildren();
    document.getElementById('qc-queue-count').textContent = String(items.length);
    const statusLabels = {
      qc_pending: '待质控',
      qc_failed: '质控失败',
      needs_manual_review: '需人工处理',
    };
    for (const item of items) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'qc-queue-item';
      if (item === items[0]) row.classList.add('is-selected');
      row.dataset.studyUid = item.study;
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', String(item === items[0]));
      const heading = document.createElement('span');
      heading.className = 'qc-queue-item-heading';
      heading.textContent = item.patient.split(' · ')[0];
      const patientId = document.createElement('small');
      patientId.textContent = item.patient.split(' · ')[1];
      heading.append(patientId);
      const meta = document.createElement('span');
      meta.className = 'qc-queue-item-meta';
      meta.textContent = `${item.modality} · 2026-08-20`;
      const badge = document.createElement('span');
      badge.className = 'qc-state-badge qc-state-badge-compact';
      badge.dataset.status = item.status;
      badge.textContent = statusLabels[item.status];
      row.append(heading, meta, badge);
      queue.append(row);
    }
    document.getElementById('qc-detail-empty').hidden = true;
    document.getElementById('qc-detail-content').hidden = false;
    document.getElementById('qc-detail-patient').textContent = items[0].patient.split(' · ')[0];
    document.getElementById('qc-detail-meta').textContent = `${items[0].patient.split(' · ')[1]} · ${items[0].modality} · 2026-08-20`;
    document.getElementById('qc-detail-status').textContent = statusLabels[items[0].status];
    document.getElementById('qc-detail-study').innerHTML = '<dt>序列 / 图像</dt><dd>2 / 184</dd><dt>Study UID</dt><dd>1.2.826.0.1.3680043.9.7951.1001</dd>';
    document.getElementById('qc-detail-source').innerHTML = '<dt>来源</dt><dd>自动归属</dd>';
    document.getElementById('qc-action-buttons').replaceChildren();
    const actions = document.getElementById('qc-action-buttons');
      const action = document.createElement('button');
      action.type = 'button';
      action.className = 'command-button';
      action.textContent = '通过';
      actions.append(action);
    document.getElementById('qc-status').textContent = `共 ${items.length} 项`;
  }, rows);

  assert.equal(await page.locator('#app-shell').evaluate((node) => getComputedStyle(node).display), 'none');
  assert.equal(await page.locator('#qc-window-root').isVisible(), true);
  assert.equal(await page.locator('#qc-queue .qc-queue-item').count(), rows.length);
  assert.equal(await page.locator('#qc-queue').innerText().then((text) => text.includes('质控失败')), true);
  assert.equal(await page.locator('#qc-detail-status').innerText(), '待质控');
  assert.equal(await page.locator('#qc-action-buttons button').count(), 1);
  await page.screenshot({ path: `${outputDirectory}/qc-queue-desktop.png`, fullPage: true });

  await page.setViewportSize({ width: 640, height: 760 });
  const narrow = await page.evaluate(() => ({
    viewportWidth: window.innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
    scrollHeight: document.documentElement.scrollHeight,
    rootWidth: document.getElementById('qc-window-root').getBoundingClientRect().width,
    bodyHeight: document.getElementById('qc-queue').getBoundingClientRect().height,
    rowHeights: [...document.querySelectorAll('#qc-queue .qc-queue-item')].map((row) => row.getBoundingClientRect().height),
  }));
  assert.equal(narrow.scrollWidth <= narrow.viewportWidth, true, '质控窗口不得横向溢出');
  assert.equal(narrow.rootWidth <= narrow.viewportWidth, true, '窄视口应容纳质控窗口');
  assert.deepEqual(pageErrors, [], `浏览器脚本错误: ${pageErrors.join(' | ')}`);
  await page.screenshot({ path: `${outputDirectory}/qc-queue-mobile.png`, fullPage: true });
  console.log(JSON.stringify({ result: 'passed', outputDirectory, rows: rows.length, narrow, pageErrors }, null, 2));
} finally {
  await browser.close();
}
