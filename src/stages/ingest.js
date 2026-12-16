import fs from 'node:fs';
import path from 'node:path';
import exifr from 'exifr';
import { chromium } from 'playwright-core';
import {
  CACHE_DIR,
  IMAGE_EXTS,
  VIDEO_EXTS,
  getChromePath,
  getFfmpegPath,
  getFfprobePath,
  getProjectDir,
} from '../utils/paths.js';
import { listMediaFiles, sha1File } from '../utils/manifest.js';
import { mapPool, runCmd } from '../utils/exec.js';
import { appendRun, markStageDone, readProjectState } from '../utils/state.js';

function parseIso6709(str) {
  if (!str) return null;
  const m = String(str).match(/([+-]\d+(?:\.\d+)?)([+-]\d+(?:\.\d+)?)/);
  if (!m) return null;
  const lat = Number(m[1]);
  const lon = Number(m[2]);
  if (Number.isNaN(lat) || Number.isNaN(lon)) return null;
  return [Number(lat.toFixed(6)), Number(lon.toFixed(6))];
}

function toOffsetIso(date, tzOffset = '+07:00') {
  const m = tzOffset.match(/^([+-])(\d{2}):(\d{2})$/);
  const sign = m && m[1] === '-' ? -1 : 1;
  const offsetMin = m ? sign * (parseInt(m[2], 10) * 60 + parseInt(m[3], 10)) : 420;
  const shifted = new Date(date.getTime() + offsetMin * 60000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())}T${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}:${pad(shifted.getUTCSeconds())}${tzOffset}`;
}

function parseFraction(str) {
  if (!str) return null;
  const parts = String(str).split('/');
  if (parts.length === 2) {
    const a = Number(parts[0]);
    const b = Number(parts[1]);
    return b ? Number((a / b).toFixed(3)) : null;
  }
  const n = Number(str);
  return Number.isNaN(n) ? null : Number(n.toFixed(3));
}

function extractRotation(videoStream) {
  if (!videoStream) return 0;
  if (videoStream.tags?.rotate) {
    return ((parseInt(videoStream.tags.rotate, 10) % 360) + 360) % 360;
  }
  if (Array.isArray(videoStream.side_data_list)) {
    for (const sd of videoStream.side_data_list) {
      if (sd.rotation !== undefined) {
        return ((parseInt(sd.rotation, 10) % 360) + 360) % 360;
      }
    }
  }
  return 0;
}

export async function probeMedia(absPath) {
  const { stdout } = await runCmd(getFfprobePath(), [
    '-v', 'quiet',
    '-print_format', 'json',
    '-show_format',
    '-show_streams',
    absPath,
  ]);
  return JSON.parse(stdout);
}

async function generateThumb(absPath, type, outPath) {
  if (fs.existsSync(outPath) && fs.statSync(outPath).size > 0) return;
  const ffmpeg = getFfmpegPath();
  const args = type === 'video'
    ? ['-y', '-ss', '0.5', '-i', absPath, '-frames:v', '1', '-vf', 'scale=360:-2', '-q:v', '4', outPath]
    : ['-y', '-i', absPath, '-frames:v', '1', '-vf', 'scale=360:-2', '-q:v', '4', outPath];
  try {
    await runCmd(ffmpeg, args);
  } catch {
    // Fallback for very short videos (< 0.5s)
    await runCmd(ffmpeg, ['-y', '-i', absPath, '-frames:v', '1', '-vf', 'scale=360:-2', '-q:v', '4', outPath]);
  }
}

async function generateProxy(absPath, displayW, displayH, outPath) {
  if (fs.existsSync(outPath) && fs.statSync(outPath).size > 0) return;
  const ffmpeg = getFfmpegPath();
  // Cap long side at 1920 and short side at 1080 while keeping aspect ratio & even dimensions
  const isPortrait = displayH > displayW;
  const scaleFilter = isPortrait
    ? "scale='min(1080,iw)':'min(1920,ih)':force_original_aspect_ratio=decrease,scale=trunc(iw/2)*2:trunc(ih/2)*2"
    : "scale='min(1920,iw)':'min(1080,ih)':force_original_aspect_ratio=decrease,scale=trunc(iw/2)*2:trunc(ih/2)*2";

  const tmpOut = outPath + '.tmp.mp4';
  await runCmd(ffmpeg, [
    '-y',
    '-i', absPath,
    '-vf', `${scaleFilter},fps=30`,
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22', '-pix_fmt', 'yuv420p',
    '-vsync', 'cfr',
    '-c:a', 'aac', '-b:a', '128k', '-ar', '48000',
    '-movflags', '+faststart',
    tmpOut,
  ]);
  await fs.promises.rename(tmpOut, outPath);
}

export async function renderContactSheets(items, outDir, { cols = 5, rows = 4, titlePrefix = 'Ingest Contact Sheet' } = {}) {
  fs.mkdirSync(outDir, { recursive: true });
  const perSheet = cols * rows;
  const sheetPaths = [];
  const chromePath = getChromePath();

  if (!chromePath || items.length === 0) return sheetPaths;

  const browser = await chromium.launch({ executablePath: chromePath, headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1800, height: 1120 } });
    for (let s = 0; s < items.length; s += perSheet) {
      const slice = items.slice(s, s + perSheet);
      const sheetNum = String(Math.floor(s / perSheet) + 1).padStart(2, '0');
      const cards = slice.map((item) => {
        const b64 = item.thumbPath && fs.existsSync(item.thumbPath)
          ? `data:image/jpeg;base64,${fs.readFileSync(item.thumbPath).toString('base64')}`
          : '';
        const metaLine = item.type === 'video'
          ? `${item.duration?.toFixed(1) || '?'}s | ${item.width}x${item.height}`
          : `IMG | ${item.width}x${item.height}`;
        return `<div class="card">
          <div class="img-wrap">${b64 ? `<img src="${b64}" />` : '<div class="missing">NO THUMB</div>'}</div>
          <div class="meta">
            <div class="name">${item.id} · ${item.path}</div>
            <div class="sub">${metaLine} · ${(item.takenAt || '').slice(0, 10)}</div>
          </div>
        </div>`;
      }).join('');

      await page.setContent(`<!doctype html><html><head><meta charset="utf-8"><style>
        * { box-sizing: border-box; margin: 0; padding: 0; }
        body { background: #0f172a; color: #f8fafc; font-family: -apple-system, BlinkMacSystemFont, sans-serif; padding: 20px; }
        h1 { font-size: 20px; margin-bottom: 14px; color: #e2e8f0; }
        .grid { display: grid; grid-template-columns: repeat(${cols}, 1fr); gap: 12px; }
        .card { background: #1e293b; border-radius: 8px; overflow: hidden; border: 1px solid #334155; }
        .img-wrap { width: 100%; height: 190px; background: #020617; display: flex; align-items: center; justify-content: center; overflow: hidden; }
        .img-wrap img { width: 100%; height: 100%; object-fit: contain; }
        .meta { padding: 8px 10px; }
        .name { font-size: 12px; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: #facc15; }
        .sub { font-size: 11px; color: #94a3b8; margin-top: 2px; }
      </style></head><body>
        <h1>${titlePrefix} #${sheetNum} (${s + 1}-${s + slice.length} / ${items.length})</h1>
        <div class="grid">${cards}</div>
      </body></html>`);

      const outPath = path.join(outDir, `sheet-${sheetNum}.jpg`);
      await page.screenshot({ path: outPath, type: 'jpeg', quality: 85 });
      sheetPaths.push(outPath);
    }
  } finally {
    await browser.close();
  }
  return sheetPaths;
}

export async function runIngest(id, { skipProxies = false, concurrency = 4 } = {}) {
  const startedAt = new Date().toISOString();
  const state = readProjectState(id);
  const projectDir = getProjectDir(id);
  const sourceRoot = state.config.sourceRoot;
  const tz = state.config.timezone || '+07:00';

  const relFiles = await listMediaFiles(sourceRoot, { recursive: false });
  const mediaFiles = relFiles.filter((rel) => {
    const ext = path.extname(rel).toLowerCase();
    return IMAGE_EXTS.has(ext) || VIDEO_EXTS.has(ext);
  });

  console.log(`[ingest] Quét ${mediaFiles.length} file media từ ${sourceRoot}...`);
  const ingestCacheRoot = path.join(CACHE_DIR, 'ingest');
  fs.mkdirSync(ingestCacheRoot, { recursive: true });

  const errors = [];
  let doneCount = 0;

  const mediaItems = await mapPool(mediaFiles, concurrency, async (rel, idx) => {
    const abs = path.join(sourceRoot, rel);
    const ext = path.extname(rel).toLowerCase();
    const type = VIDEO_EXTS.has(ext) ? 'video' : 'image';
    const mediaId = `m${String(idx + 1).padStart(4, '0')}`;

    try {
      const stat = await fs.promises.stat(abs);
      const sha1 = await sha1File(abs);
      const itemCacheDir = path.join(ingestCacheRoot, sha1);
      fs.mkdirSync(itemCacheDir, { recursive: true });

      const metaCachePath = path.join(itemCacheDir, 'meta.json');
      let probed;
      if (fs.existsSync(metaCachePath)) {
        probed = JSON.parse(fs.readFileSync(metaCachePath, 'utf8'));
      } else {
        probed = await probeMedia(abs);
        fs.writeFileSync(metaCachePath, JSON.stringify(probed), 'utf8');
      }

      const vStream = (probed.streams || []).find((s) => s.codec_type === 'video');
      const aStream = (probed.streams || []).find((s) => s.codec_type === 'audio');
      const rotation = extractRotation(vStream);
      let rawW = vStream?.width || 0;
      let rawH = vStream?.height || 0;
      const swapped = rotation === 90 || rotation === 270;
      const width = swapped ? rawH : rawW;
      const height = swapped ? rawW : rawH;
      const duration = type === 'video' ? Number(parseFloat(probed.format?.duration || vStream?.duration || 0).toFixed(3)) : null;
      const fps = type === 'video' ? parseFraction(vStream?.avg_frame_rate || vStream?.r_frame_rate) : null;

      let takenDate = null;
      let timeSource = 'mtime';
      let gps = null;

      if (type === 'image') {
        try {
          const exif = await exifr.parse(abs, { gps: true, tiff: true, exif: true });
          const dt = exif?.DateTimeOriginal || exif?.CreateDate || exif?.ModifyDate;
          if (dt instanceof Date && !Number.isNaN(dt.getTime())) {
            takenDate = dt;
            timeSource = 'exif';
          }
          if (typeof exif?.latitude === 'number' && typeof exif?.longitude === 'number') {
            gps = [Number(exif.latitude.toFixed(6)), Number(exif.longitude.toFixed(6))];
          }
        } catch {
          // PNGs or stripped JPEGs may lack EXIF
        }
      } else {
        const tags = { ...(probed.format?.tags || {}), ...(vStream?.tags || {}) };
        const ct = tags.creation_time || tags['com.apple.quicktime.creationdate'];
        if (ct) {
          const d = new Date(ct);
          if (!Number.isNaN(d.getTime())) {
            takenDate = d;
            timeSource = 'video_meta';
          }
        }
        gps = parseIso6709(tags['com.apple.quicktime.location.ISO6709'] || tags.location || tags['location-eng']);
      }

      if (!takenDate) {
        takenDate = stat.mtime;
        timeSource = 'mtime';
      }

      const thumbPath = path.join(itemCacheDir, 'thumb.jpg');
      await generateThumb(abs, type, thumbPath);

      let proxyPath = null;
      if (type === 'video' && !skipProxies) {
        proxyPath = path.join(itemCacheDir, 'proxy.mp4');
        await generateProxy(abs, width, height, proxyPath);
      }

      doneCount++;
      if (doneCount % 15 === 0 || doneCount === mediaFiles.length) {
        console.log(`[ingest] Tiến độ: ${doneCount}/${mediaFiles.length}`);
      }

      return {
        id: mediaId,
        path: rel,
        type,
        size: stat.size,
        takenAt: toOffsetIso(takenDate, tz),
        timeSource,
        duration,
        width,
        height,
        fps,
        rotation,
        hasAudio: Boolean(aStream),
        gps,
        sha1,
        thumbPath,
        proxyPath,
      };
    } catch (err) {
      errors.push({ id: mediaId, path: rel, error: err.message });
      return null;
    }
  });

  const validMedia = mediaItems.filter(Boolean);
  const sheets = await renderContactSheets(validMedia, path.join(projectDir, 'qa', 'ingest'));

  const ingestResult = {
    version: 1,
    projectId: id,
    sourceRoot,
    generatedAt: new Date().toISOString(),
    totalScanned: mediaFiles.length,
    okCount: validMedia.length,
    errorCount: errors.length,
    errors,
    contactSheets: sheets.map((s) => path.relative(projectDir, s)),
    media: validMedia,
  };

  const outPath = path.join(projectDir, 'ingest.json');
  fs.writeFileSync(outPath, JSON.stringify(ingestResult, null, 2) + '\n', 'utf8');
  markStageDone(id, 'ingest');

  appendRun(id, {
    stage: 'ingest',
    actor: 'runner',
    startedAt,
    finishedAt: new Date().toISOString(),
    status: errors.length === 0 ? 'ok' : 'warn',
    checks: { total: mediaFiles.length, ok: validMedia.length, errors: errors.length, sheets: sheets.length },
    artifacts: ['ingest.json', ...ingestResult.contactSheets],
    notes: errors.length ? `${errors.length} file lỗi` : `Ingest thành công ${validMedia.length} file`,
  });

  console.log(`[ingest] Hoàn tất: ${validMedia.length}/${mediaFiles.length} file OK, ${errors.length} lỗi, ${sheets.length} contact sheet.`);
  return ingestResult;
}
