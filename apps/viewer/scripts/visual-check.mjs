import { chromium } from 'playwright-core';
import { mkdir } from 'node:fs/promises';

const baseUrl = process.env.VIEWER_URL ?? 'http://127.0.0.1:1420';
const executablePath = process.env.PLAYWRIGHT_EXECUTABLE_PATH
  ?? '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge';
const outputDirectory = process.env.VISUAL_OUTPUT_DIR ?? '/tmp/remote-pacs-phase6';
await mkdir(outputDirectory, { recursive: true });

const browser = await chromium.launch({
  executablePath,
  headless: true,
  args: ['--enable-webgl', '--ignore-gpu-blocklist', '--use-angle=swiftshader'],
});

try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const browserErrors = [];
  page.on('pageerror', (error) => browserErrors.push(error.message));
  await page.goto(baseUrl, { waitUntil: 'networkidle' });
  await page.screenshot({ path: `${outputDirectory}/login-desktop.png`, fullPage: true });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: `${outputDirectory}/login-mobile.png`, fullPage: true });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.evaluate(() => {
    document.querySelector('#login-screen').hidden = true;
    document.querySelector('#app-shell').style.display = 'grid';
    document.querySelector('#mpr-projection-control').hidden = false;
    document.querySelector('#vr-controls').hidden = true;
  });
  const toolbarMetrics = await page.evaluate(() => {
    const toolbar = document.querySelector('#toolbar');
    return {
      viewportWidth: window.innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      toolbarScrollWidth: toolbar.scrollWidth,
      toolbarWidth: toolbar.clientWidth,
    };
  });
  await page.screenshot({ path: `${outputDirectory}/mpr-toolbar-desktop.png`, fullPage: true });
  await page.setViewportSize({ width: 2048, height: 900 });
  const wideToolbarMetrics = await page.evaluate(() => {
    const toolbar = document.querySelector('#toolbar');
    return {
      viewportWidth: window.innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      toolbarScrollWidth: toolbar.scrollWidth,
      toolbarWidth: toolbar.clientWidth,
    };
  });
  await page.screenshot({ path: `${outputDirectory}/mpr-toolbar-wide.png`, fullPage: true });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.evaluate(() => {
    for (const button of document.querySelectorAll('[data-toolbar-menu-button], .toolbar-menu-panel button')) {
      button.disabled = false;
    }
  });
  await page.click('#measurement-menu-button');
  const desktopMenuBounds = await menuBounds(page, '#measurement-menu-panel');
  await page.screenshot({ path: `${outputDirectory}/toolbar-menu-desktop.png`, fullPage: true });
  await page.keyboard.press('Escape');
  await page.evaluate(() => {
    document.querySelector('#mask-menu-button').disabled = false;
  });
  await page.click('#mask-menu-button');
  const desktopMaskBounds = await menuBounds(page, '#mask-menu-panel');
  await page.screenshot({ path: `${outputDirectory}/mask-ai-desktop.png`, fullPage: true });
  await page.click('#mask-menu-button');

  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('#view-menu-button').scrollIntoViewIfNeeded();
  await page.click('#view-menu-button');
  const mobileMenuBounds = await menuBounds(page, '#view-menu-panel');
  await page.screenshot({ path: `${outputDirectory}/toolbar-menu-mobile.png`, fullPage: true });
  await page.keyboard.press('Escape');
  await page.locator('#mask-menu-button').scrollIntoViewIfNeeded();
  await page.click('#mask-menu-button');
  const mobileMaskBounds = await menuBounds(page, '#mask-menu-panel');
  await page.screenshot({ path: `${outputDirectory}/mask-ai-mobile.png`, fullPage: true });
  await page.click('#mask-menu-button');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.evaluate(() => {
    document.querySelector('#mpr-projection-control').hidden = true;
    document.querySelector('#vr-controls').hidden = false;
  });
  await page.screenshot({ path: `${outputDirectory}/vr-toolbar-desktop.png`, fullPage: true });
  browserErrors.length = 0;

  await page.evaluate(async () => {
    const host = document.createElement('div');
    host.id = 'visual-volume-host';
    Object.assign(host.style, {
      position: 'fixed',
      inset: '0',
      zIndex: '10000',
      background: '#080b0d',
    });
    const canvas = document.createElement('canvas');
    canvas.id = 'visual-volume-canvas';
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    host.append(canvas);
    document.body.append(host);

    const { VolumeRenderer } = await import('/src/volume-renderer.ts');
    const dimensions = [48, 48, 48];
    const voxels = new Uint16Array(dimensions[0] * dimensions[1] * dimensions[2]);
    for (let z = 0; z < dimensions[2]; z += 1) {
      for (let y = 0; y < dimensions[1]; y += 1) {
        for (let x = 0; x < dimensions[0]; x += 1) {
          const dx = (x - 23.5) / 18;
          const dy = (y - 23.5) / 15;
          const dz = (z - 23.5) / 20;
          const shell = Math.exp(-Math.abs(Math.sqrt(dx * dx + dy * dy + dz * dz) - 0.72) * 12);
          const core = Math.exp(-(dx * dx + dy * dy + dz * dz) * 4);
          voxels[(z * dimensions[1] + y) * dimensions[0] + x] = Math.round(
            Math.min(1, shell * 0.72 + core * 0.8) * 65_535,
          );
        }
      }
    }
    const renderer = new VolumeRenderer(
      canvas,
      voxels.buffer,
      {
        dimensions,
        spacing_mm: [0.8, 0.8, 1.2],
        value_range: [-1000, 1800],
        byte_length: voxels.byteLength,
        available: true,
        unavailable_reason: null,
      },
      { windowCenter: 500, windowWidth: 1800, preset: 'bone_color', quality: 'medium' },
    );
    renderer.resize(window.innerWidth, window.innerHeight);
    window.__phase6VolumeRenderer = renderer;
  });
  await page.waitForTimeout(1200);
  const desktopPixels = await countVolumePixels(page);
  await page.screenshot({ path: `${outputDirectory}/volume-desktop.png` });

  await page.setViewportSize({ width: 390, height: 640 });
  await page.evaluate(() => {
    window.__phase6VolumeRenderer.resize(window.innerWidth, window.innerHeight);
  });
  await page.waitForTimeout(500);
  const mobilePixels = await countVolumePixels(page);
  await page.screenshot({ path: `${outputDirectory}/volume-mobile.png` });
  await page.evaluate(() => window.__phase6VolumeRenderer.dispose());

  const mprPixels = await page.evaluate(async () => {
    const { GpuMprRenderer } = await import('/src/gpu-mpr-renderer.ts');
    const { Renderer } = await import('/src/renderer.ts');
    const host = document.createElement('div');
    Object.assign(host.style, { position: 'fixed', inset: '0', zIndex: '10000' });
    const imageCanvas = document.createElement('canvas');
    const overlayCanvas = document.createElement('canvas');
    host.append(imageCanvas, overlayCanvas);
    document.body.append(host);

    const dimensions = [32, 32, 16];
    const voxels = new Uint16Array(dimensions[0] * dimensions[1] * dimensions[2]);
    for (let z = 0; z < dimensions[2]; z += 1) {
      for (let y = 0; y < dimensions[1]; y += 1) {
        for (let x = 0; x < dimensions[0]; x += 1) {
          const dx = (x - 15.5) / 11;
          const dy = (y - 15.5) / 9;
          const dz = (z - 7.5) / 6;
          const value = Math.exp(-(dx * dx + dy * dy + dz * dz) * 2.5);
          voxels[(z * dimensions[1] + y) * dimensions[0] + x] = Math.round(value * 65535);
        }
      }
    }
    const plane = {
      plane: 'axial', rows: 32, cols: 32, slice_count: 16,
      pixel_spacing_mm: 1, slice_spacing_mm: 1,
      // The application offsets this origin for the selected slice in
      // mprSlicePlaneMetadata(). Keep the fixture aligned with that contract
      // so the pixel assertion exercises an actual rendered slice.
      origin: [0, 0, 8], x_axis: [1, 0, 0], y_axis: [0, 1, 0], normal: [0, 0, 1],
    };
    const metadata = {
      source_origin: [0, 0, 0], source_x_axis: [1, 0, 0], source_y_axis: [0, 1, 0], source_normal: [0, 0, 1],
      source_spacing_mm: [1, 1, 1], dimensions,
      volume_rendering: {
        dimensions, spacing_mm: [1, 1, 1], value_range: [0, 1],
        byte_length: voxels.byteLength, available: true, unavailable_reason: null,
      },
    };
    const gpu = new GpuMprRenderer(voxels.buffer, metadata, {
      windowCenter: 0.5, windowWidth: 1, inverted: false,
      projection: 'slice', slabThicknessMm: 1, voiFunction: 'LINEAR',
    });
    const renderer = new Renderer(imageCanvas, overlayCanvas);
    renderer.resize(320, 240);
    gpu.resize(320, 240);
    gpu.setPlane(plane);
    gpu.setView({ plane: 'axial', sliceIndex: 8, zoom: 1, panX: 0, panY: 0, rotation: 0, flipHorizontal: false, flipVertical: false, inverted: false }, 320, 240);
    gpu.render();
    await renderer.drawExternalImageAsync(gpu.getCanvas());
    const context = imageCanvas.getContext('2d');
    const pixels = context.getImageData(0, 0, imageCanvas.width, imageCanvas.height).data;
    let count = 0;
    for (let index = 0; index < pixels.length; index += 4) {
      if (pixels[index] + pixels[index + 1] + pixels[index + 2] > 45) count += 1;
    }
    renderer.resize(320, 240);
    const resizedPixels = context.getImageData(0, 0, imageCanvas.width, imageCanvas.height).data;
    let resizedCount = 0;
    for (let index = 0; index < resizedPixels.length; index += 4) {
      if (resizedPixels[index] + resizedPixels[index + 1] + resizedPixels[index + 2] > 45) resizedCount += 1;
    }
    const gpuCanvas = gpu.getCanvas();
    const gpuContext = gpuCanvas.getContext('webgl2');
    const gpuPixels = new Uint8Array(gpuCanvas.width * gpuCanvas.height * 4);
    gpuContext.readPixels(0, 0, gpuCanvas.width, gpuCanvas.height, gpuContext.RGBA, gpuContext.UNSIGNED_BYTE, gpuPixels);
    let gpuCount = 0;
    for (let index = 0; index < gpuPixels.length; index += 4) {
      if (gpuPixels[index] + gpuPixels[index + 1] + gpuPixels[index + 2] > 45) gpuCount += 1;
    }
    gpu.dispose();
    host.remove();
    return { count, resizedCount, gpuCount };
  });

  if (desktopPixels < 500 || mobilePixels < 100 || mprPixels.count < 500
    || mprPixels.resizedCount < 500 || mprPixels.gpuCount < 500) {
    throw new Error(`渲染画布像素不足: desktop=${desktopPixels}, mobile=${mobilePixels}, mpr=${JSON.stringify(mprPixels)}`);
  }
  if (toolbarMetrics.scrollWidth > toolbarMetrics.viewportWidth) {
    throw new Error(`桌面布局出现横向溢出: ${JSON.stringify(toolbarMetrics)}`);
  }
  if (wideToolbarMetrics.scrollWidth > wideToolbarMetrics.viewportWidth) {
    throw new Error(`宽屏桌面布局出现横向溢出: ${JSON.stringify(wideToolbarMetrics)}`);
  }
  if (!desktopMenuBounds.insideViewport || !mobileMenuBounds.insideViewport) {
    throw new Error(`工具栏菜单超出视口: ${JSON.stringify({ desktopMenuBounds, mobileMenuBounds })}`);
  }
  if (!desktopMaskBounds.insideViewport || !mobileMaskBounds.insideViewport) {
    throw new Error(`Mask 菜单超出视口: ${JSON.stringify({ desktopMaskBounds, mobileMaskBounds })}`);
  }
  if (browserErrors.length) throw new Error(`浏览器错误: ${browserErrors.join(' | ')}`);
  console.log(JSON.stringify({
    toolbarMetrics,
    wideToolbarMetrics,
    desktopMenuBounds,
    mobileMenuBounds,
    desktopMaskBounds,
    mobileMaskBounds,
    desktopPixels,
    mobilePixels,
    mprPixels,
    outputDirectory,
  }));
} finally {
  await browser.close();
}

async function countVolumePixels(page) {
  return page.evaluate(() => {
    const canvas = document.querySelector('#visual-volume-canvas');
    const context = canvas.getContext('webgl2');
    const volume = window.__phase6VolumeRenderer;
    volume.renderer.render(volume.scene, volume.camera);
    context.finish();
    const pixels = new Uint8Array(canvas.width * canvas.height * 4);
    context.readPixels(0, 0, canvas.width, canvas.height, context.RGBA, context.UNSIGNED_BYTE, pixels);
    let count = 0;
    for (let index = 0; index < pixels.length; index += 4) {
      if (pixels[index] + pixels[index + 1] + pixels[index + 2] > 45) count += 1;
    }
    return count;
  });
}

async function menuBounds(page, selector) {
  return page.locator(selector).evaluate((panel) => {
    const rect = panel.getBoundingClientRect();
    return {
      left: rect.left,
      top: rect.top,
      right: rect.right,
      bottom: rect.bottom,
      insideViewport: rect.left >= 0
        && rect.top >= 0
        && rect.right <= window.innerWidth
        && rect.bottom <= window.innerHeight,
    };
  });
}
