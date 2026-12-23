import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { CACHE_DIR, VLOG_DIR, getChromePath } from '../utils/paths.js';
import { sha256Text } from '../utils/manifest.js';
import { renderOverlayHtml } from './components.js';
import { loadThemeForStyle } from '../styles/presets.js';

export function loadTheme(customPath = null, styleId = null) {
  if (styleId) {
    return loadThemeForStyle(styleId, customPath);
  }
  const p = customPath || path.join(VLOG_DIR, 'theme.json');
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

export async function renderOverlaysToPngs(overlays, { width = 1920, height = 1080, theme = loadTheme() } = {}) {
  const outDir = path.join(CACHE_DIR, 'overlays', `${width}x${height}`);
  fs.mkdirSync(outDir, { recursive: true });

  const results = [];
  const toRender = [];

  for (let idx = 0; idx < overlays.length; idx++) {
    const ov = overlays[idx];
    const midFrame = Math.floor(Math.max(1, (ov.end - ov.start) / 2));
    const html = renderOverlayHtml(ov, theme, { width, height, localFrame: midFrame });
    const hash = sha256Text(html).slice(0, 16);
    const pngPath = path.join(outDir, `${ov.type}-${hash}.png`);
    results.push({ index: idx, overlay: ov, pngPath });
    if (!fs.existsSync(pngPath) || fs.statSync(pngPath).size === 0) {
      toRender.push({ html, pngPath });
    }
  }

  if (toRender.length > 0) {
    const chromePath = getChromePath();
    if (!chromePath) {
      throw new Error('Không tìm thấy Chrome/Chromium để render overlay PNG.');
    }
    const browser = await chromium.launch({ executablePath: chromePath, headless: true });
    try {
      const page = await browser.newPage({ viewport: { width, height } });
      for (const item of toRender) {
        await page.setContent(item.html, { waitUntil: 'networkidle', timeout: 8000 }).catch(() => {});
        await page.evaluate(() => Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 2000))])).catch(() => {});
        await page.screenshot({ path: item.pngPath, omitBackground: true });
      }
    } finally {
      await browser.close();
    }
  }

  return results;
}
