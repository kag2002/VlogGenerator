import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_SOURCE_ROOT,
  SOURCE_MANIFEST_PATH,
  getFfmpegPath,
  getProjectDir,
} from '../utils/paths.js';
import { verifySourceManifest } from '../utils/manifest.js';
import { mapPool, runCmd } from '../utils/exec.js';
import { appendRun, readProjectState } from '../utils/state.js';
import { loadTheme, renderOverlaysToPngs } from '../overlays/render-overlays.js';

export function validateEdl({ edl, mediaIndex, voiceTiming, sourceRoot, theme = loadTheme() }) {
  const errors = [];
  const warnings = [];

  if (!edl || !Array.isArray(edl.clips) || edl.clips.length === 0) {
    errors.push('edl.json không có clip nào.');
    return { ok: false, errors, warnings };
  }

  const fps = edl.fps || 30;
  const duration = edl.duration;
  const mediaMap = new Map(mediaIndex.media.map((m) => [m.id, m]));
  const segSet = new Set();
  for (const ev of mediaIndex.events) {
    for (const seg of ev.segments) segSet.add(seg.id);
  }

  if (voiceTiming && duration !== voiceTiming.totalFrames) {
    errors.push(`edl.duration (${duration}) không khớp tổng frame giọng (${voiceTiming.totalFrames}).`);
  }

  // Sort check & continuous coverage [0, duration)
  let expectedStart = 0;
  for (let i = 0; i < edl.clips.length; i++) {
    const c = edl.clips[i];
    if (c.start !== expectedStart) {
      errors.push(`Clip #${i} (cue ${c.cue}): hở hoặc chồng frame (kỳ vọng start=${expectedStart}, thực tế=${c.start}).`);
    }
    if (c.end <= c.start) {
      errors.push(`Clip #${i} (cue ${c.cue}): end (${c.end}) <= start (${c.start}).`);
    }
    const len = c.end - c.start;
    if (len < 12 && !c.allowShort) {
      errors.push(`Clip #${i} (cue ${c.cue}): quá ngắn (${len} frame < 12) mà không gắn allowShort.`);
    }

    const media = mediaMap.get(c.media);
    if (!media) {
      errors.push(`Clip #${i}: media "${c.media}" không tồn tại trong media-index.json.`);
      expectedStart = c.end;
      continue;
    }
    if (c.segment && !segSet.has(c.segment)) {
      errors.push(`Clip #${i}: segment "${c.segment}" không tồn tại trong media-index.json.`);
    }

    const absPath = path.join(sourceRoot, media.path);
    if (!fs.existsSync(absPath)) {
      errors.push(`Clip #${i}: file nguồn không tồn tại (${media.path}).`);
    }

    const speed = Number(c.speed ?? 1.0);
    if (speed < 0.75 || speed > 1.5) {
      errors.push(`Clip #${i}: speed (${speed}) ngoài khoảng [0.75, 1.5].`);
    }

    const durSec = len / fps;
    if (media.type === 'image') {
      if (durSec > 5.05) {
        errors.push(`Clip #${i} (ảnh ${media.path}): thời lượng ${durSec.toFixed(2)}s vượt giới hạn 5s.`);
      }
      if (!c.kenBurns && !c.allowShort) {
        errors.push(`Clip #${i} (ảnh ${media.path}): thiếu hiệu ứng Ken Burns.`);
      }
    } else {
      const srcIn = Number(c.srcIn ?? 0);
      const neededEnd = srcIn + durSec * speed;
      if (srcIn < 0) {
        errors.push(`Clip #${i}: srcIn âm (${srcIn}).`);
      }
      if (media.duration && neededEnd > media.duration + 0.08) {
        errors.push(
          `Clip #${i} (${media.path}): srcIn (${srcIn}) + dur*speed (${(durSec * speed).toFixed(2)}) = ${neededEnd.toFixed(2)}s vượt media.duration (${media.duration}s).`
        );
      }
      if (c.audio?.mode === 'nat' && !media.hasAudio) {
        errors.push(`Clip #${i} (${media.path}): audio.mode="nat" nhưng media không có âm thanh.`);
      }
    }

    if (c.transition?.type === 'xfade') {
      const tf = Number(c.transition.frames || 0);
      if (tf < 6 || tf > 15) {
        warnings.push(`Clip #${i}: xfade ${tf} frame (khuyên 8-12 frame).`);
      }
    }

    expectedStart = c.end;
  }

  if (expectedStart !== duration) {
    errors.push(`EDL không phủ kín [0, ${duration}): kết thúc tại frame ${expectedStart}.`);
  }

  // Validate overlays (including strict non-overlap for Captions)
  const maxLines = theme?.caption?.maxLines ?? 2;
  const maxChars = theme?.caption?.maxCharsPerLine ?? 42;
  const captions = [];
  for (let i = 0; i < (edl.overlays || []).length; i++) {
    const ov = edl.overlays[i];
    if (ov.start < 0 || ov.end > duration || ov.end <= ov.start) {
      errors.push(`Overlay #${i} (${ov.type}): khoảng frame [${ov.start}, ${ov.end}) ngoài [0, ${duration}).`);
    }
    if (ov.type === 'Caption') {
      captions.push(ov);
      const lines = ov.props?.lines || [];
      if (lines.length > maxLines) {
        errors.push(`Overlay Caption #${i} (cue ${ov.cue}): ${lines.length} dòng > ${maxLines}.`);
      }
      for (const l of lines) {
        if (l.length > maxChars) {
          errors.push(`Overlay Caption #${i} (cue ${ov.cue}): dòng quá dài (${l.length} > ${maxChars} ký tự): "${l}".`);
        }
      }
    }
  }
  captions.sort((a, b) => a.start - b.start);
  for (let i = 1; i < captions.length; i++) {
    if (captions[i].start < captions[i - 1].end) {
      errors.push(
        `Overlay Caption chồng nhau giữa cue ${captions[i - 1].cue} [${captions[i - 1].start},${captions[i - 1].end}) và cue ${captions[i].cue} [${captions[i].start},${captions[i].end}).`
      );
    }
  }

  return { ok: errors.length === 0, errors, warnings };
}

async function renderQaFrame({ edl, mediaMap, ingestMap, sourceRoot, frame, overlayAssets, outPath }) {
  const clip = edl.clips.find((c) => frame >= c.start && frame < c.end) || edl.clips[edl.clips.length - 1];
  const media = mediaMap.get(clip.media);
  const ing = ingestMap.get(clip.media);
  const absSrc = ing?.proxyPath && fs.existsSync(ing.proxyPath) ? ing.proxyPath : path.join(sourceRoot, media.path);

  const localSec = ((frame - clip.start) / (edl.fps || 30)) * (clip.speed ?? 1.0);
  const seekSec = media.type === 'image' ? 0 : Math.max(0, (clip.srcIn || 0) + localSec);
  const targetAR = 1920 / 1080;
  const srcAR = media.width && media.height ? media.width / media.height : targetAR;
  const needsContainBlur = Math.abs(srcAR - targetAR) > 0.14;

  const activeOverlays = overlayAssets.filter((oa) => frame >= oa.overlay.start && frame < oa.overlay.end);

  const ffmpeg = getFfmpegPath();
  const args = ['-y'];
  if (media.type === 'video') {
    args.push('-ss', seekSec.toFixed(3), '-i', absSrc);
  } else {
    args.push('-i', absSrc);
  }
  for (const oa of activeOverlays) {
    args.push('-i', oa.pngPath);
  }

  const filters = [];
  if (needsContainBlur) {
    filters.push(
      '[0:v]split=2[bg][fg]',
      '[bg]scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,boxblur=28:4,eq=brightness=-0.16,setsar=1[bg2]',
      '[fg]scale=1920:1080:force_original_aspect_ratio=decrease,setsar=1[fg2]',
      '[bg2][fg2]overlay=(W-w)/2:(H-h)/2,setsar=1[v0]'
    );
  } else {
    filters.push('[0:v]scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,setsar=1[v0]');
  }

  let cur = 'v0';
  for (let i = 0; i < activeOverlays.length; i++) {
    const next = `vo${i + 1}`;
    filters.push(`[${cur}][${i + 1}:v]overlay=0:0[${next}]`);
    cur = next;
  }

  args.push('-filter_complex', filters.join(';'), '-map', `[${cur}]`, '-frames:v', '1', outPath);
  await runCmd(ffmpeg, args);
}

function buildQaIndexHtml(cueRows) {
  const rowsHtml = cueRows
    .map((r) => {
      const imgs = r.files
        .map((f) => `<div class="frame"><img src="${path.basename(f.path)}" /><div class="lbl">${f.tag} (f=${f.frame})</div></div>`)
        .join('');
      return `<div class="cue">
        <div class="head">Cue ${r.n} · ${r.section || ''} · frames ${r.startFrame}-${r.startFrame + r.frames} (${(r.frames / 30).toFixed(1)}s)</div>
        <div class="txt">${r.text || '<em>[Silent / Nat audio]</em>'}</div>
        <div class="frames">${imgs}</div>
      </div>`;
    })
    .join('');

  return `<!doctype html><html><head><meta charset="utf-8"><title>Vlog QA Grid</title><style>
    body { background: #0f172a; color: #f8fafc; font-family: -apple-system, BlinkMacSystemFont, sans-serif; padding: 24px; }
    h1 { color: #facc15; margin-bottom: 18px; }
    .cue { background: #1e293b; border: 1px solid #334155; border-radius: 10px; padding: 14px; margin-bottom: 16px; }
    .head { font-size: 13px; font-weight: 700; color: #38bdf8; }
    .txt { font-size: 15px; margin: 6px 0 10px; color: #f1f5f9; }
    .frames { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; }
    .frame { background: #020617; border-radius: 6px; overflow: hidden; }
    .frame img { width: 100%; display: block; }
    .lbl { font-size: 11px; color: #94a3b8; padding: 4px 8px; }
  </style></head><body><h1>QA Thị giác tự động (${cueRows.length} cues)</h1>${rowsHtml}</body></html>`;
}

export async function runVerify(id, { skipFrames = false } = {}) {
  const startedAt = new Date().toISOString();
  const state = readProjectState(id);
  const projectDir = getProjectDir(id);

  const edl = JSON.parse(fs.readFileSync(path.join(projectDir, 'edl.json'), 'utf8'));
  const mediaIndex = JSON.parse(fs.readFileSync(path.join(projectDir, 'media-index.json'), 'utf8'));
  const voiceTimingPath = path.join(projectDir, 'voice', 'voice.timing.json');
  const voiceTiming = fs.existsSync(voiceTimingPath) ? JSON.parse(fs.readFileSync(voiceTimingPath, 'utf8')) : null;
  const ingestPath = path.join(projectDir, 'ingest.json');
  const ingestData = fs.existsSync(ingestPath) ? JSON.parse(fs.readFileSync(ingestPath, 'utf8')) : { media: [] };

  const theme = loadTheme(null, state.config?.style || null);
  const res = validateEdl({ edl, mediaIndex, voiceTiming, sourceRoot: state.config.sourceRoot, theme });

  // Verify source manifest SHA-1 if project uses default source root
  let manifestCheck = { ok: true, checked: 0, mismatches: [] };
  if (path.resolve(state.config.sourceRoot) === path.resolve(DEFAULT_SOURCE_ROOT) && fs.existsSync(SOURCE_MANIFEST_PATH)) {
    manifestCheck = await verifySourceManifest(state.config.sourceRoot, SOURCE_MANIFEST_PATH);
    if (!manifestCheck.ok) {
      res.ok = false;
      res.errors.push(`source-manifest.json có ${manifestCheck.mismatches.length} file sai lệch SHA-1!`);
    }
  }

  for (const w of res.warnings) console.log(`[verify WARN] ${w}`);
  for (const e of res.errors) console.error(`[verify FAIL] ${e}`);

  const qaDir = path.join(projectDir, 'qa', 'auto');
  fs.mkdirSync(qaDir, { recursive: true });
  const qaFiles = [];

  if (res.ok && !skipFrames && voiceTiming) {
    console.log(`[verify] EDL hợp lệ. Đang render ảnh QA cho ${voiceTiming.cues.length} cue...`);
    const overlayAssets = await renderOverlaysToPngs(edl.overlays || [], {
      width: edl.width || 1920,
      height: edl.height || 1080,
      theme,
    });
    const mediaMap = new Map(mediaIndex.media.map((m) => [m.id, m]));
    const ingestMap = new Map((ingestData.media || []).map((m) => [m.id, m]));

    const tasks = [];
    const cueRows = [];
    for (const tc of voiceTiming.cues) {
      const nn = String(tc.n).padStart(2, '0');
      const fA = Math.min(tc.startFrame + Math.min(20, Math.floor(tc.frames / 4)), tc.startFrame + tc.frames - 1);
      const fB = tc.startFrame + Math.floor(tc.frames / 2);
      const fC = Math.max(tc.startFrame, tc.startFrame + tc.frames - Math.min(3, Math.max(1, Math.floor(tc.frames / 4))));
      const triples = [
        { tag: 'a', frame: fA, path: path.join(qaDir, `cue-${nn}-a.png`) },
        { tag: 'b', frame: fB, path: path.join(qaDir, `cue-${nn}-b.png`) },
        { tag: 'c', frame: fC, path: path.join(qaDir, `cue-${nn}-c.png`) },
      ];
      cueRows.push({ ...tc, files: triples });
      for (const t of triples) {
        tasks.push(t);
        qaFiles.push(path.relative(projectDir, t.path));
      }
    }

    await mapPool(tasks, 4, async (t) => {
      await renderQaFrame({
        edl,
        mediaMap,
        ingestMap,
        sourceRoot: state.config.sourceRoot,
        frame: t.frame,
        overlayAssets,
        outPath: t.path,
      });
    });

    const htmlPath = path.join(qaDir, 'index.html');
    fs.writeFileSync(htmlPath, buildQaIndexHtml(cueRows), 'utf8');
    qaFiles.push(path.relative(projectDir, htmlPath));
  }

  const reportPath = path.join(qaDir, 'verify-report.json');
  fs.writeFileSync(reportPath, JSON.stringify({ ...res, manifestCheck, qaFiles }, null, 2) + '\n', 'utf8');

  appendRun(id, {
    stage: 'verify',
    actor: 'runner',
    startedAt,
    finishedAt: new Date().toISOString(),
    status: res.ok ? 'ok' : 'error',
    checks: { errors: res.errors.length, warnings: res.warnings.length, qaFrames: qaFiles.length },
    artifacts: ['qa/auto/verify-report.json', ...qaFiles.slice(0, 10)],
  });

  console.log(`[verify] ${res.ok ? 'XANH' : 'THẤT BẠI'} (${res.errors.length} lỗi, ${res.warnings.length} cảnh báo, ${qaFiles.length} file QA).`);
  return { ...res, manifestCheck, qaFiles };
}
