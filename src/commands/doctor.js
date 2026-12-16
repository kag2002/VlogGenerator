import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import {
  DEFAULT_SOURCE_ROOT,
  SOURCE_MANIFEST_PATH,
  VENV_PYTHON,
  getChromePath,
  getCitBaseUrl,
  getCitHeaders,
  getFfmpegPath,
  getFfprobePath,
} from '../utils/paths.js';
import { verifySourceManifest } from '../utils/manifest.js';

function tryVersion(bin, args = ['--version']) {
  try {
    const out = execFileSync(bin, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return { ok: true, detail: out.trim().split('\n')[0] };
  } catch (err) {
    return { ok: false, detail: err.message.split('\n')[0] };
  }
}

function checkDiskFreeGb() {
  try {
    const stat = fs.statfsSync(DEFAULT_SOURCE_ROOT);
    const freeGb = (Number(stat.bavail) * Number(stat.bsize)) / (1024 ** 3);
    return { ok: freeGb >= 5, detail: `${freeGb.toFixed(1)} GB trống` };
  } catch (err) {
    return { ok: false, detail: err.message };
  }
}

async function checkCit() {
  const baseUrl = getCitBaseUrl();
  try {
    const res = await fetch(`${baseUrl}/health`, {
      headers: getCitHeaders(),
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) return { ok: false, detail: `HTTP ${res.status} tại ${baseUrl}/health` };
    const data = await res.json();
    const ok = data.status === 'ok';
    return {
      ok,
      detail: `${data.status} | engine=${data.engine || '?'} | sr=${data.sample_rate || '?'} | langs=${JSON.stringify(data.languages || [])}`,
      data,
    };
  } catch (err) {
    return { ok: false, detail: `Không kết nối được ${baseUrl} (${err.cause?.code || err.message})` };
  }
}

export async function runDoctor({ json = false } = {}) {
  const checks = [];

  const nodeMajor = parseInt(process.versions.node.split('.')[0], 10);
  checks.push({ name: 'Node.js (>=20)', ok: nodeMajor >= 20, detail: `v${process.versions.node}` });

  const ffmpeg = getFfmpegPath();
  checks.push({ name: 'ffmpeg', ...tryVersion(ffmpeg, ['-version']) });

  const ffprobe = getFfprobePath();
  checks.push({ name: 'ffprobe', ...tryVersion(ffprobe, ['-version']) });

  const chrome = getChromePath();
  checks.push({ name: 'Chrome / Chromium', ok: Boolean(chrome), detail: chrome || 'Chưa tìm thấy Chrome (đặt CHROME_PATH)' });

  checks.push({ name: 'uv', ...tryVersion('uv', ['--version']) });

  if (fs.existsSync(VENV_PYTHON)) {
    const pyCheck = tryVersion(VENV_PYTHON, ['--version']);
    checks.push({ name: 'Python venv (vlog/.venv)', ...pyCheck });
    const whisperCheck = tryVersion(VENV_PYTHON, ['-c', 'import faster_whisper, scenedetect; print("faster-whisper=" + faster_whisper.__version__)']);
    checks.push({ name: 'Python deps (faster-whisper + scenedetect)', ...whisperCheck });
  } else {
    checks.push({ name: 'Python venv (vlog/.venv)', ok: false, detail: 'Chưa cài. Chạy "npm run setup"' });
    checks.push({ name: 'Python deps (faster-whisper + scenedetect)', ok: false, detail: 'Chưa cài' });
  }

  checks.push({ name: 'Dung lượng đĩa (>=5 GB)', ...checkDiskFreeGb() });

  const cit = await checkCit();
  checks.push({ name: 'CIT Voice Studio (/health)', ok: cit.ok, detail: cit.detail, optional: true });

  if (fs.existsSync(SOURCE_MANIFEST_PATH)) {
    const man = await verifySourceManifest(DEFAULT_SOURCE_ROOT, SOURCE_MANIFEST_PATH);
    checks.push({
      name: 'Toàn vẹn nguồn (source-manifest.json)',
      ok: man.ok,
      detail: man.ok ? `${man.checked}/${man.checked} file nguyên vẹn` : `${man.mismatches.length} file sai lệch`,
    });
  } else {
    checks.push({ name: 'Toàn vẹn nguồn (source-manifest.json)', ok: false, detail: 'Chưa tạo manifest' });
  }

  if (json) {
    console.log(JSON.stringify({ ok: checks.filter((c) => !c.optional).every((c) => c.ok), checks }, null, 2));
  } else {
    console.log('=== Vlog Studio Doctor ===');
    for (const c of checks) {
      const tag = c.ok ? '[OK]' : c.optional ? '[WARN]' : '[FAIL]';
      console.log(`${tag.padEnd(7)} ${c.name}: ${c.detail}`);
    }
  }

  const hardFails = checks.filter((c) => !c.ok && !c.optional);
  return { ok: hardFails.length === 0, checks };
}
