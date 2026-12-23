import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  DEFAULT_SOURCE_ROOT,
  PROJECTS_DIR,
  VLOG_DIR,
  getCitBaseUrl,
  getProjectDir,
  resolveSourceRoot,
} from '../utils/paths.js';
import {
  STAGES,
  appendFeedback,
  appendRun,
  getLatestFeedbackByKey,
  getOpenBlockingFeedback,
  readProjectState,
  readRuns,
  writeProjectState,
} from '../utils/state.js';
import { runApprove, runFeedback } from '../commands/status.js';
import { runNew, writeProjectBrief } from '../commands/new.js';
import { AGENT_PROVIDER_ORDER, detectAgentProvider, listAgentProviders } from '../agents/adapter.js';
import { citGenerate, citHealth, citVoices, extractVoiceIds, stripVoiceTags, validateVoiceTags } from '../voice/cit-client.js';
import { DEFAULT_STYLE_ID, PROSODY_PRESETS, getStylePreset, listProsodyPresets, listStylePresets } from '../styles/presets.js';
import {
  clampChallengeEvaluation,
  createDefaultChallenge,
  evaluateChallengeCompliance,
  normalizeHashtags,
  parseChallengeBrief,
  readChallenge,
  recomputeChallengeStatus,
  writeChallenge,
} from '../challenge/challenge.js';

const execFileAsync = promisify(execFile);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const INDEX_HTML_PATH = path.join(__dirname, 'index.html');
const STYLES_CSS_PATH = path.join(__dirname, 'styles.css');
const APP_JS_PATH = path.join(__dirname, 'app.js');
const STUDIO_CONFIG_PATH = path.join(VLOG_DIR, 'studio-config.json');

const VIDEO_EXTS = new Set(['.mp4', '.mov', '.m4v', '.mkv', '.avi', '.webm']);
const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.heic', '.webp']);

const jobs = new Map();
const jobProcs = new Map();
const MAX_FINISHED_JOBS = 50;

function pruneFinishedJobs() {
  const finished = [];
  for (const [id, job] of jobs.entries()) {
    if (job.status !== 'running') {
      finished.push({ id, ts: job.finishedAt || job.startedAt || '' });
    }
  }
  if (finished.length <= MAX_FINISHED_JOBS) return;
  finished.sort((a, b) => a.ts.localeCompare(b.ts));
  const excess = finished.length - MAX_FINISHED_JOBS;
  for (let i = 0; i < excess; i++) {
    jobs.delete(finished[i].id);
  }
}

function readStudioConfig() {
  const defaults = {
    preferredProvider: process.env.VLOG_AGENT_PROVIDER || 'auto',
    autoAgent: process.env.VLOG_AUTO_AGENT !== '0',
    citBaseUrl: '',
  };
  if (!fs.existsSync(STUDIO_CONFIG_PATH)) return defaults;
  try {
    const saved = JSON.parse(fs.readFileSync(STUDIO_CONFIG_PATH, 'utf8'));
    const pref = String(saved.preferredProvider || 'auto').trim();
    return {
      preferredProvider: pref === 'auto' || AGENT_PROVIDER_ORDER.includes(pref) ? pref : 'auto',
      autoAgent: typeof saved.autoAgent === 'boolean' ? saved.autoAgent : defaults.autoAgent,
      citBaseUrl: typeof saved.citBaseUrl === 'string' ? saved.citBaseUrl.trim().replace(/\/$/, '') : '',
    };
  } catch {
    return defaults;
  }
}

function writeStudioConfig(patch = {}) {
  const cur = readStudioConfig();
  const next = { ...cur };
  if (patch.preferredProvider !== undefined) {
    const pref = String(patch.preferredProvider || 'auto').trim();
    if (pref !== 'auto' && !AGENT_PROVIDER_ORDER.includes(pref)) {
      throw new Error(`Provider không hợp lệ: "${pref}".`);
    }
    next.preferredProvider = pref;
  }
  if (typeof patch.autoAgent === 'boolean') {
    next.autoAgent = patch.autoAgent;
  }
  if (typeof patch.citBaseUrl === 'string') {
    const cleaned = patch.citBaseUrl.trim().replace(/\/$/, '');
    if (cleaned && !/^https?:\/\//i.test(cleaned)) {
      throw new Error('CIT URL phải bắt đầu bằng http:// hoặc https://');
    }
    next.citBaseUrl = cleaned;
  }
  fs.writeFileSync(STUDIO_CONFIG_PATH, JSON.stringify(next, null, 2) + '\n', 'utf8');
  return next;
}

function getEffectiveCitBaseUrl() {
  const cfg = readStudioConfig();
  return cfg.citBaseUrl || getCitBaseUrl();
}

function getChildProcessEnv() {
  const cfg = readStudioConfig();
  const env = {
    ...process.env,
    VLOG_AUTO_AGENT: cfg.autoAgent ? '1' : '0',
  };
  if (cfg.preferredProvider && cfg.preferredProvider !== 'auto') {
    env.VLOG_AGENT_PROVIDER = cfg.preferredProvider;
  } else {
    delete env.VLOG_AGENT_PROVIDER;
  }
  if (cfg.citBaseUrl) {
    env.CIT_BASE_URL = cfg.citBaseUrl;
  }
  return env;
}

function safeParseJsonl(filePath) {
  if (!fs.existsSync(filePath)) return [];
  const rows = [];
  const lines = fs.readFileSync(filePath, 'utf8').split('\n').filter(Boolean);
  for (let i = 0; i < lines.length; i++) {
    try {
      rows.push(JSON.parse(lines[i]));
    } catch (err) {
      console.warn(`[server] Bỏ qua dòng JSONL lỗi (${path.basename(filePath)}:${i + 1}): ${err.message}`);
    }
  }
  return rows;
}

function safeReadRuns(id) {
  try {
    return readRuns(id);
  } catch {
    return safeParseJsonl(path.join(getProjectDir(id), 'runs.jsonl'));
  }
}

function safeGetLatestFeedbackByKey(id) {
  try {
    return getLatestFeedbackByKey(id);
  } catch {
    const all = safeParseJsonl(path.join(getProjectDir(id), 'feedback.jsonl'));
    const byKey = new Map();
    for (const item of all) {
      byKey.set(item.key || item.id, item);
    }
    return [...byKey.values()];
  }
}

function safeGetOpenBlockingFeedback(id) {
  return safeGetLatestFeedbackByKey(id).filter(
    (f) => ['open', 'planned', 'applied'].includes(f.status) && ['blocker', 'major'].includes(f.severity)
  );
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendStaticFile(res, filePath, contentType) {
  if (!fs.existsSync(filePath)) {
    res.writeHead(404);
    res.end('Not found');
    return;
  }
  const content = fs.readFileSync(filePath, 'utf8');
  res.writeHead(200, {
    'Content-Type': contentType,
    'Cache-Control': 'no-store',
  });
  res.end(content);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (c) => {
      raw += c;
      if (raw.length > 4 * 1024 * 1024) reject(new Error('Payload quá lớn'));
    });
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error('JSON không hợp lệ'));
      }
    });
    req.on('error', reject);
  });
}

function readJsonIfExists(p, fallback = null) {
  if (!fs.existsSync(p)) return fallback;
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return fallback;
  }
}

function listDirFiles(dir, exts) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => exts.some((e) => f.toLowerCase().endsWith(e)))
    .sort();
}

export function slugifyProjectId(input) {
  const base = String(input || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return base || `vlog-${Date.now().toString(36)}`;
}

export function scanMediaFolder(sourceInput = '.') {
  const sourceRoot = resolveSourceRoot(sourceInput || '.');
  if (!fs.existsSync(sourceRoot) || !fs.statSync(sourceRoot).isDirectory()) {
    return {
      ok: false,
      sourceRoot,
      error: `Thư mục không tồn tại: ${sourceRoot}`,
      videos: 0,
      images: 0,
      total: 0,
      hasExistingIndex: false,
    };
  }
  const entries = fs.readdirSync(sourceRoot, { withFileTypes: true });
  let videos = 0;
  let images = 0;
  let hasExistingIndex = false;
  for (const e of entries) {
    if (!e.isFile() || e.name.startsWith('.')) continue;
    if (e.name === 'MEDIA_INDEX.md' || e.name === 'media-index.json') {
      hasExistingIndex = true;
    }
    const ext = path.extname(e.name).toLowerCase();
    if (VIDEO_EXTS.has(ext)) videos++;
    else if (IMAGE_EXTS.has(ext)) images++;
  }
  return {
    ok: true,
    sourceRoot,
    videos,
    images,
    total: videos + images,
    hasExistingIndex,
  };
}

export function blockersFor(id, state) {
  const done = new Set(state.completedStages || []);
  const openBlocking = safeGetOpenBlockingFeedback(id);
  const eventsBlockers = [];
  const scriptBlockers = [];
  const editBlockers = [];

  if (!done.has('index')) {
    eventsBlockers.push({ code: 'missing-stage', message: 'Cần chạy xong bước index trước khi duyệt Events.' });
  }
  if (!done.has('script')) {
    scriptBlockers.push({ code: 'missing-stage', message: 'Cần chạy xong bước script (plan-check xanh) trước khi duyệt Script.' });
  }
  if (!done.has('edit')) {
    editBlockers.push({ code: 'missing-stage', message: 'Cần chạy xong bước edit + verify trước khi duyệt Edit.' });
  }
  for (const fb of openBlocking) {
    editBlockers.push({
      code: fb.code,
      severity: fb.severity,
      cue: fb.cue,
      message: `Finding [${fb.severity}] cue=${fb.cue ?? 'global'} (${fb.code}): ${fb.message}`,
    });
  }
  return { events: eventsBlockers, script: scriptBlockers, edit: editBlockers };
}

function getActiveJobForProject(id) {
  for (const job of jobs.values()) {
    if (job.projectId === id && job.status === 'running') {
      return job;
    }
  }
  return null;
}

function getLastJobForProject(id) {
  let latest = null;
  for (const job of jobs.values()) {
    if (job.projectId !== id) continue;
    if (!latest || (job.startedAt || '') > (latest.startedAt || '')) {
      latest = job;
    }
  }
  return latest;
}

function fileMeta(dir, relPath) {
  if (!relPath) return null;
  const abs = path.join(dir, relPath);
  if (!fs.existsSync(abs)) return null;
  try {
    const st = fs.statSync(abs);
    if (!st.isFile()) return null;
    return {
      path: relPath,
      size: st.size,
      mtimeMs: Math.floor(st.mtimeMs),
      mtime: st.mtime.toISOString(),
    };
  } catch {
    return null;
  }
}

function readTextIfExists(p) {
  if (!fs.existsSync(p)) return '';
  try {
    return fs.readFileSync(p, 'utf8');
  } catch {
    return '';
  }
}

function listProjectsSummary() {
  if (!fs.existsSync(PROJECTS_DIR)) return [];
  const entries = fs.readdirSync(PROJECTS_DIR, { withFileTypes: true });
  const list = [];
  for (const e of entries) {
    if (!e.isDirectory() || e.name.startsWith('.')) continue;
    const statePath = path.join(PROJECTS_DIR, e.name, 'state.json');
    if (!fs.existsSync(statePath)) continue;
    try {
      const state = readProjectState(e.name);
      const mp4 = path.join(PROJECTS_DIR, e.name, 'render', `${e.name}.mp4`);
      const mp4_9x16 = path.join(PROJECTS_DIR, e.name, 'render', `${e.name}-9x16.mp4`);
      const hasRender16x9 = fs.existsSync(mp4);
      const hasRender9x16 = fs.existsSync(mp4_9x16);
      const stylePreset = getStylePreset(state.config?.style || DEFAULT_STYLE_ID);
      const challenge = readChallenge(e.name);
      const activeJob = getActiveJobForProject(e.name);
      list.push({
        id: e.name,
        title: state.config?.title || e.name,
        target: state.config?.target || '',
        aspect: state.config?.aspect || '16:9',
        voice: state.config?.voice || '',
        sourceRoot: state.config?.sourceRoot || '',
        style: stylePreset.id,
        styleName: stylePreset.name,
        idea: state.config?.idea || '',
        completedStages: state.completedStages || [],
        approvals: state.approvals,
        openBlocking: safeGetOpenBlockingFeedback(e.name).length,
        hasRender: hasRender16x9 || hasRender9x16,
        hasRender16x9,
        hasRender9x16,
        isRunning: Boolean(activeJob),
        activeJobId: activeJob?.id || null,
        hasChallenge: Boolean(challenge),
        challengeDeadline: challenge?.parsed?.deadline || '',
        challengeStatus: challenge?.status || null,
        submissionsCount: challenge?.submissions?.length || 0,
        updatedAt: state.updatedAt,
      });
    } catch {
      // skip invalid
    }
  }
  return list.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
}

function getProjectDetail(id) {
  const dir = getProjectDir(id);
  const state = readProjectState(id);
  const mediaIndex = readJsonIfExists(path.join(dir, 'media-index.json'));
  const ingestData = readJsonIfExists(path.join(dir, 'ingest.json'));
  const cues = readJsonIfExists(path.join(dir, 'cues.json'), []);
  const pronounce = readJsonIfExists(path.join(dir, 'pronounce.json'), {});
  const voiceTiming = readJsonIfExists(path.join(dir, 'voice', 'voice.timing.json'));
  const voiceManifest = readJsonIfExists(path.join(dir, 'voice', 'manifest.json'));
  const verifyReport = readJsonIfExists(path.join(dir, 'qa', 'auto', 'verify-report.json'));
  const feedback = safeGetLatestFeedbackByKey(id);
  const allRuns = safeReadRuns(id);
  const runs = allRuns.slice(-25).reverse();
  const latestRenderRun = [...allRuns].reverse().find((r) => r.stage === 'render');

  const ingestSheets = listDirFiles(path.join(dir, 'qa', 'ingest'), ['.jpg', '.png']).map((f) => `qa/ingest/${f}`);
  const planSheets = listDirFiles(path.join(dir, 'qa', 'plan'), ['.jpg', '.png']).map((f) => `qa/plan/${f}`);
  const qaAutoPngs = listDirFiles(path.join(dir, 'qa', 'auto'), ['.png']).map((f) => `qa/auto/${f}`);
  const final16x9 = listDirFiles(path.join(dir, 'qa', 'final', '16x9'), ['.png']).map((f) => `qa/final/16x9/${f}`);
  const final9x16 = listDirFiles(path.join(dir, 'qa', 'final', '9x16'), ['.png']).map((f) => `qa/final/9x16/${f}`);

  const renderMp4 = fs.existsSync(path.join(dir, 'render', `${id}.mp4`)) ? `render/${id}.mp4` : null;
  const render9x16 = fs.existsSync(path.join(dir, 'render', `${id}-9x16.mp4`)) ? `render/${id}-9x16.mp4` : null;
  const renderSrt = fs.existsSync(path.join(dir, 'render', `${id}.srt`)) ? `render/${id}.srt` : null;
  const hasRender = Boolean(renderMp4 || render9x16);

  const chaptersPath = path.join(dir, 'deliver', 'chapters.txt');
  const descPath = path.join(dir, 'deliver', 'DESCRIPTION.md');
  const transcriptPath = path.join(dir, 'deliver', 'transcript.txt');
  const promptsPath = path.join(dir, 'PROMPTS.md');
  const publishPath = path.join(dir, 'deliver', 'PUBLISH.json');
  const briefPath = path.join(dir, 'brief.md');
  const bgmPath = path.join(dir, 'music', 'vlog-upbeat-bgm.wav');
  const stylePreset = getStylePreset(state.config?.style || DEFAULT_STYLE_ID);
  const challenge = readChallenge(id);
  const publish = readJsonIfExists(publishPath);
  const compliance = evaluateChallengeCompliance({ challenge, hasRender, publish });

  const mediaMap = new Map((mediaIndex?.media || []).map((m) => [m.id, m]));
  const ingestMap = new Map((ingestData?.media || []).map((m) => [m.id, m]));

  const events = (mediaIndex?.events || []).map((e) => {
    const segs = (e.segments || []).map((s) => {
      const m = mediaMap.get(s.media) || ingestMap.get(s.media) || {};
      const ing = ingestMap.get(s.media) || {};
      const hasThumb = Boolean(ing.thumbPath && fs.existsSync(ing.thumbPath));
      const hasProxy = Boolean(ing.proxyPath && fs.existsSync(ing.proxyPath));
      return {
        id: s.id,
        media: s.media,
        path: m.path || s.media,
        type: m.type || 'image',
        duration: m.duration ?? null,
        in: s.in ?? 0,
        out: s.out ?? (m.duration || 4),
        label: s.label || '',
        notes: s.notes || '',
        speech: Boolean(s.speech),
        introCandidate: Boolean(s.introCandidate),
        excluded: Boolean(s.excluded),
        quality: s.quality ?? 0.8,
        thumbUrl: hasThumb || m.type === 'image' ? `/api/projects/${id}/media/${s.media}/thumb` : null,
        proxyUrl: hasProxy || m.path ? `/api/projects/${id}/media/${s.media}/proxy` : null,
      };
    });

    const seenPreview = new Set();
    const previewMedia = [];
    for (const seg of segs) {
      if (seenPreview.has(seg.media)) continue;
      seenPreview.add(seg.media);
      previewMedia.push({
        media: seg.media,
        path: seg.path,
        type: seg.type,
        thumbUrl: seg.thumbUrl,
        proxyUrl: seg.proxyUrl,
      });
      if (previewMedia.length >= 4) break;
    }

    return {
      id: e.id,
      title: e.title,
      start: e.start,
      end: e.end,
      tags: e.tags || [],
      segmentCount: segs.length,
      activeCount: segs.filter((s) => !s.excluded).length,
      summary: e.summary,
      previewMedia,
      segments: segs,
    };
  });

  // Collect clean uncaptioned source thumbs for Thumbnail preview fallback
  const uncaptionedThumbs = [];
  const seenThumbMedia = new Set();
  for (const ev of events) {
    for (const seg of ev.segments) {
      if (!seg.thumbUrl || seg.excluded || seenThumbMedia.has(seg.media)) continue;
      seenThumbMedia.add(seg.media);
      uncaptionedThumbs.push({ media: seg.media, path: seg.path, thumbUrl: seg.thumbUrl });
      if (uncaptionedThumbs.length >= 12) break;
    }
    if (uncaptionedThumbs.length >= 12) break;
  }
  if (uncaptionedThumbs.length === 0) {
    for (const ing of ingestData?.media || []) {
      if (ing.thumbPath && fs.existsSync(ing.thumbPath)) {
        uncaptionedThumbs.push({
          media: ing.id,
          path: ing.path || ing.id,
          thumbUrl: `/api/projects/${id}/media/${ing.id}/thumb`,
        });
        if (uncaptionedThumbs.length >= 12) break;
      }
    }
  }

  const renderMp4Meta = fileMeta(dir, renderMp4);
  const render9x16Meta = fileMeta(dir, render9x16);
  const voiceTimingMeta = fileMeta(dir, 'voice/voice.timing.json');
  const deliverables = [
    { key: 'mp4', label: 'Video 16:9 (MP4)', ...fileMeta(dir, `render/${id}.mp4`), path: renderMp4 || `render/${id}.mp4`, exists: Boolean(renderMp4) },
    { key: 'mp4_9x16', label: 'Video 9:16 (MP4)', ...fileMeta(dir, `render/${id}-9x16.mp4`), path: render9x16 || `render/${id}-9x16.mp4`, exists: Boolean(render9x16) },
    { key: 'srt', label: 'Phụ đề (SRT)', ...fileMeta(dir, `render/${id}.srt`), path: renderSrt || `render/${id}.srt`, exists: Boolean(renderSrt) },
    { key: 'transcript', label: 'Transcript (.txt)', ...fileMeta(dir, 'deliver/transcript.txt'), path: 'deliver/transcript.txt', exists: fs.existsSync(transcriptPath) },
    { key: 'chapters', label: 'Chapters (.txt)', ...fileMeta(dir, 'deliver/chapters.txt'), path: 'deliver/chapters.txt', exists: fs.existsSync(chaptersPath) },
    { key: 'description', label: 'DESCRIPTION.md', ...fileMeta(dir, 'deliver/DESCRIPTION.md'), path: 'deliver/DESCRIPTION.md', exists: fs.existsSync(descPath) },
    { key: 'prompts', label: 'PROMPTS.md', ...fileMeta(dir, 'PROMPTS.md'), path: 'PROMPTS.md', exists: fs.existsSync(promptsPath) },
  ];

  return {
    id,
    stages: STAGES,
    state,
    stylePreset,
    blockers: blockersFor(id, state),
    activeJob: getActiveJobForProject(id),
    lastJob: getLastJobForProject(id),
    brief: readTextIfExists(briefPath),
    events,
    mediaCount: mediaIndex?.media?.length || ingestData?.media?.length || 0,
    cues,
    pronounce,
    scriptMd: readTextIfExists(path.join(dir, 'script.md')),
    voiceTiming,
    voiceMeta: {
      generatedAt: voiceManifest?.generatedAt || null,
      mtimeMs: voiceTimingMeta?.mtimeMs || null,
    },
    verifyReport,
    feedback,
    openBlocking: safeGetOpenBlockingFeedback(id).length,
    runs,
    ingestSheets,
    planSheets,
    qaAutoPngs,
    final16x9,
    final9x16,
    uncaptionedThumbUrl: uncaptionedThumbs[0]?.thumbUrl || null,
    uncaptionedThumbs,
    hasRender,
    renderMp4,
    render9x16,
    renderMeta: {
      mp4: renderMp4Meta,
      mp4_9x16: render9x16Meta,
      srt: fileMeta(dir, renderSrt),
    },
    renderChecks: latestRenderRun?.checks || null,
    deliverables,
    hasBgm: fs.existsSync(bgmPath),
    chapters: readTextIfExists(chaptersPath),
    description: readTextIfExists(descPath),
    transcript: readTextIfExists(transcriptPath),
    srt: renderSrt ? readTextIfExists(path.join(dir, renderSrt)) : '',
    promptsMd: readTextIfExists(promptsPath),
    publish,
    challenge,
    compliance,
  };
}

function serveAbsoluteFile(req, res, absPath) {
  if (!absPath || !fs.existsSync(absPath)) {
    res.writeHead(404);
    res.end('Not found');
    return;
  }
  const stat = fs.statSync(absPath);
  if (!stat.isFile()) {
    res.writeHead(404);
    res.end('Not found');
    return;
  }
  const ext = path.extname(absPath).toLowerCase();
  const mimeMap = {
    '.mp4': 'video/mp4',
    '.mov': 'video/quicktime',
    '.wav': 'audio/wav',
    '.mp3': 'audio/mpeg',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.srt': 'text/plain; charset=utf-8',
    '.txt': 'text/plain; charset=utf-8',
    '.md': 'text/plain; charset=utf-8',
  };
  const mime = mimeMap[ext] || 'application/octet-stream';
  const etag = `"${stat.size}-${Math.floor(stat.mtimeMs)}"`;
  const lastModified = stat.mtime.toUTCString();
  const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
  const downloadHeaders = urlObj.searchParams.get('download') === '1'
    ? { 'Content-Disposition': `attachment; filename="${path.basename(absPath).replace(/"/g, '')}"` }
    : {};

  const range = req.headers.range;
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (!m || (!m[1] && !m[2])) {
      res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
      res.end();
      return;
    }
    let start;
    let end;
    if (!m[1] && m[2]) {
      const suffixLen = parseInt(m[2], 10);
      start = Math.max(0, stat.size - suffixLen);
      end = stat.size - 1;
    } else {
      start = parseInt(m[1], 10);
      end = m[2] ? Math.min(stat.size - 1, parseInt(m[2], 10)) : stat.size - 1;
    }
    if (Number.isNaN(start) || Number.isNaN(end) || start < 0 || start >= stat.size || start > end) {
      res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
      res.end();
      return;
    }
    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${stat.size}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': end - start + 1,
      'Content-Type': mime,
      'Cache-Control': 'no-cache',
      ETag: etag,
      'Last-Modified': lastModified,
      ...downloadHeaders,
    });
    fs.createReadStream(absPath, { start, end }).pipe(res);
  } else {
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, { ETag: etag, 'Cache-Control': 'no-cache' });
      res.end();
      return;
    }
    res.writeHead(200, {
      'Content-Length': stat.size,
      'Content-Type': mime,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-cache',
      ETag: etag,
      'Last-Modified': lastModified,
      ...downloadHeaders,
    });
    fs.createReadStream(absPath).pipe(res);
  }
}

function serveProjectFile(req, res, id, relPath) {
  const projectDir = path.resolve(getProjectDir(id));
  const absPath = path.resolve(projectDir, relPath);
  if (!absPath.startsWith(projectDir + path.sep)) {
    res.writeHead(404);
    res.end('Not found');
    return;
  }
  serveAbsoluteFile(req, res, absPath);
}

function serveProjectMediaAsset(req, res, id, mediaId, kind) {
  const dir = getProjectDir(id);
  const state = readProjectState(id);
  const ingestData = readJsonIfExists(path.join(dir, 'ingest.json'));
  const mediaIndex = readJsonIfExists(path.join(dir, 'media-index.json'));
  const ing = (ingestData?.media || []).find((m) => m.id === mediaId);
  const med = (mediaIndex?.media || []).find((m) => m.id === mediaId) || ing;
  if (!med) {
    res.writeHead(404);
    res.end('Media not found');
    return;
  }
  if (kind === 'thumb') {
    if (ing?.thumbPath && fs.existsSync(ing.thumbPath)) {
      return serveAbsoluteFile(req, res, ing.thumbPath);
    }
    if (med.type === 'image' && med.path && state.config?.sourceRoot) {
      const srcPath = path.resolve(state.config.sourceRoot, med.path);
      if (srcPath.startsWith(path.resolve(state.config.sourceRoot) + path.sep) && fs.existsSync(srcPath)) {
        return serveAbsoluteFile(req, res, srcPath);
      }
    }
    res.writeHead(404);
    res.end('Thumbnail not found');
    return;
  }
  if (kind === 'proxy') {
    if (ing?.proxyPath && fs.existsSync(ing.proxyPath)) {
      return serveAbsoluteFile(req, res, ing.proxyPath);
    }
    if (med.path && state.config?.sourceRoot) {
      const srcPath = path.resolve(state.config.sourceRoot, med.path);
      if (srcPath.startsWith(path.resolve(state.config.sourceRoot) + path.sep) && fs.existsSync(srcPath)) {
        return serveAbsoluteFile(req, res, srcPath);
      }
    }
  }
  res.writeHead(404);
  res.end('Not found');
}

function buildCliStageArgs(id, stage, { aspect = '16:9', useBgm = true, regenerate = false, qaAgent = false, auto = false, forcePublish = false } = {}) {
  const args = [path.join(VLOG_DIR, 'src', 'cli.js'), 'run', id, '--stage', stage];
  if (stage === 'index' && auto) args.push('--auto');
  if (stage === 'render') {
    args.push('--aspect', aspect);
    const bgm = path.join(getProjectDir(id), 'music', 'vlog-upbeat-bgm.wav');
    if (useBgm && fs.existsSync(bgm)) args.push('--music', bgm);
  }
  if (stage === 'edit' && regenerate) args.push('--regenerate');
  if (stage === 'edit' && qaAgent) args.push('--run-qa-agent');
  if (stage === 'deliver' && forcePublish) args.push('--force-publish');
  return args;
}

function spawnStagePromise(job, args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, {
      cwd: VLOG_DIR,
      env: getChildProcessEnv(),
    });
    jobProcs.set(job.id, child);
    child.stdout.on('data', (d) => {
      job.log += d.toString('utf8');
    });
    child.stderr.on('data', (d) => {
      job.log += d.toString('utf8');
    });
    child.on('close', (code, signal) => {
      jobProcs.delete(job.id);
      resolve({ code, signal });
    });
    child.on('error', (err) => {
      job.log += `\n[error] ${err.message}\n`;
      jobProcs.delete(job.id);
      resolve({ code: 1, signal: null });
    });
  });
}

function startStageJob(id, { stage, aspect = '16:9', useBgm = true, regenerate = true, qaAgent = false, auto = false, forcePublish = false }) {
  const jobId = crypto.randomUUID().slice(0, 8);
  const args = buildCliStageArgs(id, stage, { aspect, useBgm, regenerate, qaAgent, auto, forcePublish });

  const job = {
    id: jobId,
    projectId: id,
    stage,
    mode: 'single',
    status: 'running',
    stopped: false,
    log: `[job ${jobId}] Khởi chạy stage "${stage}"...\n`,
    startedAt: new Date().toISOString(),
  };
  jobs.set(jobId, job);

  spawnStagePromise(job, args).then(({ code, signal }) => {
    if (job.stopped) {
      job.status = 'stopped';
    } else {
      job.status = code === 0 ? 'done' : 'error';
    }
    job.exitCode = code;
    job.signal = signal;
    job.finishedAt = new Date().toISOString();
    pruneFinishedJobs();
  });

  return job;
}

function startFullPipelineJob(id, { aspect = '16:9', useBgm = true, autoApprove = false, force = false, until = null } = {}) {
  const jobId = crypto.randomUUID().slice(0, 8);
  const untilIdx = until && STAGES.includes(until) ? STAGES.indexOf(until) : STAGES.length - 1;
  const stagesToRun = STAGES.slice(0, untilIdx + 1);
  const job = {
    id: jobId,
    projectId: id,
    stage: 'pipeline',
    currentStage: null,
    totalStages: stagesToRun.length,
    mode: 'pipeline',
    status: 'running',
    stopped: false,
    log: `[job ${jobId}] Bắt đầu chạy toàn luồng (${autoApprove ? 'tự động duyệt các gate' : 'dừng tại các gate chờ duyệt'})...\n`,
    startedAt: new Date().toISOString(),
  };
  jobs.set(jobId, job);

  (async () => {
    try {
      for (const stage of stagesToRun) {
        if (job.stopped) break;
        const state = readProjectState(id);

        // Handle approval gates
        if (stage === 'script' && !state.approvals.events.approved) {
          if (autoApprove) {
            runApprove(id, 'events');
            job.log += `[auto-approve] Đã tự động duyệt gate "events".\n`;
          } else {
            job.log += `\n[PAUSE] Đã xong "index". Mời duyệt Events trên UI rồi bấm chạy tiếp.\n`;
            job.status = 'paused';
            job.pausedAt = 'events';
            job.finishedAt = new Date().toISOString();
            pruneFinishedJobs();
            return;
          }
        }
        if (stage === 'voice' && !state.approvals.script.approved) {
          if (autoApprove) {
            runApprove(id, 'script');
            job.log += `[auto-approve] Đã tự động duyệt gate "script".\n`;
          } else {
            job.log += `\n[PAUSE] Đã xong "script". Mời duyệt Script trên UI rồi bấm chạy tiếp.\n`;
            job.status = 'paused';
            job.pausedAt = 'script';
            job.finishedAt = new Date().toISOString();
            pruneFinishedJobs();
            return;
          }
        }
        if (stage === 'render' && !state.approvals.edit.approved) {
          if (autoApprove && safeGetOpenBlockingFeedback(id).length === 0) {
            runApprove(id, 'edit');
            job.log += `[auto-approve] Đã tự động duyệt gate "edit".\n`;
          } else {
            job.log += `\n[PAUSE] Đã xong "edit". Mời kiểm tra QA và duyệt Edit trên UI trước khi render.\n`;
            job.status = 'paused';
            job.pausedAt = 'edit';
            job.finishedAt = new Date().toISOString();
            pruneFinishedJobs();
            return;
          }
        }

        if (state.completedStages.includes(stage) && !force) {
          job.log += `[skip] Stage "${stage}" đã hoàn tất.\n`;
          continue;
        }

        job.currentStage = stage;
        job.log += `\n--- Chạy stage: ${stage} ---\n`;
        const args = buildCliStageArgs(id, stage, { aspect, useBgm, regenerate: stage === 'edit' });
        const { code } = await spawnStagePromise(job, args);
        if (job.stopped) {
          job.status = 'stopped';
          job.finishedAt = new Date().toISOString();
          pruneFinishedJobs();
          return;
        }
        if (code !== 0) {
          job.status = 'error';
          job.exitCode = code;
          job.log += `\n[ERROR] Stage "${stage}" dừng với mã lỗi ${code}.\n`;
          job.finishedAt = new Date().toISOString();
          pruneFinishedJobs();
          return;
        }
        const postState = readProjectState(id);
        if (stage === 'script' && !postState.completedStages.includes('script')) {
          job.status = 'paused';
          job.pausedAt = 'script-manual';
          job.log += `\n[PAUSE] Stage "script" đang ở chế độ thủ công (chưa có cues.json/shots.plan.json). Hãy tạo script/cues rồi chạy lại.\n`;
          job.finishedAt = new Date().toISOString();
          pruneFinishedJobs();
          return;
        }
      }
      job.status = job.stopped ? 'stopped' : 'done';
      job.exitCode = 0;
      job.log += `\n[DONE] Đã hoàn tất luồng pipeline.\n`;
      job.finishedAt = new Date().toISOString();
      pruneFinishedJobs();
    } catch (err) {
      job.status = 'error';
      job.log += `\n[ERROR] ${err.message}\n`;
      job.finishedAt = new Date().toISOString();
      pruneFinishedJobs();
    }
  })();

  return job;
}

export function stopJob(jobId) {
  const job = jobs.get(jobId);
  if (!job) return null;
  job.stopped = true;
  const proc = jobProcs.get(jobId);
  if (proc) {
    job.log += `\n[STOP] Người dùng yêu cầu dừng tác vụ...\n`;
    try {
      proc.kill('SIGTERM');
      setTimeout(() => {
        if (jobProcs.get(jobId) === proc) {
          try {
            proc.kill('SIGKILL');
          } catch {
            // already exited
          }
        }
      }, 2000).unref();
    } catch {
      // ignore
    }
  }
  job.status = 'stopped';
  job.finishedAt = new Date().toISOString();
  return job;
}

export function createUiServer() {
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const pathname = decodeURIComponent(url.pathname);

      // Static UI assets
      if (req.method === 'GET' && pathname === '/') {
        return sendStaticFile(res, INDEX_HTML_PATH, 'text/html; charset=utf-8');
      }
      if (req.method === 'GET' && pathname === '/assets/styles.css') {
        return sendStaticFile(res, STYLES_CSS_PATH, 'text/css; charset=utf-8');
      }
      if (req.method === 'GET' && pathname === '/assets/app.js') {
        return sendStaticFile(res, APP_JS_PATH, 'application/javascript; charset=utf-8');
      }

      // Styles & defaults (including canonical prosody list)
      if (req.method === 'GET' && pathname === '/api/styles') {
        return sendJson(res, 200, {
          styles: listStylePresets(),
          defaultStyle: DEFAULT_STYLE_ID,
          defaultSourceRoot: DEFAULT_SOURCE_ROOT,
          prosodies: listProsodyPresets(),
          prosodyMap: PROSODY_PRESETS,
        });
      }

      // Parse raw challenge brief without creating project
      if (req.method === 'POST' && pathname === '/api/challenge/parse') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, { ok: true, parsed: parseChallengeBrief(body.rawBrief || '') });
      }

      // Overview dashboard across all Challenges (Phương án B)
      if (req.method === 'GET' && pathname === '/api/challenges/overview') {
        const summaries = listProjectsSummary();
        const items = summaries.map((p) => {
          const ch = readChallenge(p.id);
          const pub = readJsonIfExists(path.join(getProjectDir(p.id), 'deliver', 'PUBLISH.json'));
          const comp = evaluateChallengeCompliance({ challenge: ch, hasRender: p.hasRender, publish: pub });
          const ev = ch?.evaluation || {};
          const sc = ev.scores || {};
          const scoreVals = [sc.objective, sc.compliance, sc.quality, sc.creativity].filter((n) => Number(n) > 0);
          const avgScore = scoreVals.length ? Number((scoreVals.reduce((a, b) => a + Number(b), 0) / scoreVals.length).toFixed(1)) : 0;
          return {
            id: p.id,
            title: p.title,
            style: p.style,
            completedStages: p.completedStages.length,
            hasRender: p.hasRender,
            hasChallenge: Boolean(ch),
            deadline: ch?.parsed?.deadline || '',
            status: ch?.status || (p.hasRender ? 'ready' : 'in_progress'),
            submissionsCount: ch?.submissions?.length || 0,
            submittedToBtc: Boolean((ch?.submissions || []).some((s) => s.submittedToBtc)),
            complianceOk: comp.filter((c) => c.ok).length,
            complianceTotal: comp.length,
            views: Number(ev.views || 0),
            reactions: Number(ev.reactions || 0),
            comments: Number(ev.comments || 0),
            shares: Number(ev.shares || 0),
            avgScore,
          };
        });
        const totals = items.reduce(
          (acc, x) => {
            acc.projects += 1;
            if (x.submittedToBtc) acc.submitted += 1;
            acc.links += x.submissionsCount;
            acc.views += x.views;
            acc.reactions += x.reactions;
            acc.comments += x.comments;
            acc.shares += x.shares;
            return acc;
          },
          { projects: 0, submitted: 0, links: 0, views: 0, reactions: 0, comments: 0, shares: 0 }
        );
        return sendJson(res, 200, { totals, items });
      }

      // System doctor & CLI providers status (non-blocking child process, zero console.log mutation)
      if (req.method === 'GET' && pathname === '/api/system/status') {
        const studioConfig = readStudioConfig();
        let doctorRes = { ok: false, checks: [] };
        try {
          const { stdout } = await execFileAsync(
            process.execPath,
            [path.join(VLOG_DIR, 'src', 'cli.js'), 'doctor', '--json'],
            { cwd: VLOG_DIR, env: getChildProcessEnv(), timeout: 15000 }
          );
          doctorRes = JSON.parse(stdout);
        } catch (err) {
          if (err.stdout) {
            try {
              doctorRes = JSON.parse(err.stdout);
            } catch {
              doctorRes = { ok: false, checks: [{ name: 'Doctor', ok: false, detail: err.message }] };
            }
          } else {
            doctorRes = { ok: false, checks: [{ name: 'Doctor', ok: false, detail: err.message }] };
          }
        }
        return sendJson(res, 200, {
          ok: Boolean(doctorRes.ok),
          checks: doctorRes.checks || [],
          providers: listAgentProviders(),
          providerOrder: AGENT_PROVIDER_ORDER,
          preferredProvider: studioConfig.preferredProvider,
          resolvedProvider: detectAgentProvider(studioConfig.preferredProvider),
          config: studioConfig,
          activeSetupJob: getActiveJobForProject('__system__'),
          lastSetupJob: getLastJobForProject('__system__'),
        });
      }

      // Update system config (preferred CLI provider, autoAgent, CIT URL)
      if (req.method === 'PATCH' && pathname === '/api/system/config') {
        const body = await readJsonBody(req);
        const config = writeStudioConfig(body);
        return sendJson(res, 200, {
          ok: true,
          config,
          providers: listAgentProviders(),
          resolvedProvider: detectAgentProvider(config.preferredProvider),
        });
      }

      // Test CIT Voice synthesis with 1 sample sentence
      if (req.method === 'POST' && pathname === '/api/system/cit/test') {
        const body = await readJsonBody(req);
        const baseUrl = getEffectiveCitBaseUrl();
        const voices = extractVoiceIds(await citVoices(baseUrl));
        const voiceId = (body.voiceId && String(body.voiceId).trim()) || voices[0];
        if (!voiceId) {
          return sendJson(res, 400, { error: 'Không tìm thấy giọng đọc khả dụng trên CIT.' });
        }
        const text = (body.text && String(body.text).trim()) || 'Xin chào, đây là giọng đọc thử từ Vlog Studio.';
        const gen = await citGenerate({ baseUrl, text, voiceId, timeoutMs: 30000 });
        return sendJson(res, 200, {
          ok: true,
          voiceId,
          durationSeconds: gen.durationSeconds,
          sampleRate: gen.sampleRate,
          audioBase64: gen.wavBuffer.toString('base64'),
          contentType: 'audio/wav',
        });
      }

      // Trigger setup job (Python venv, faster-whisper, scenedetect, ffmpeg) from UI
      if (req.method === 'POST' && pathname === '/api/system/setup') {
        const activeSetup = getActiveJobForProject('__system__');
        if (activeSetup) {
          return sendJson(res, 409, { error: 'Đang có tác vụ Setup chạy.', job: activeSetup });
        }
        const body = await readJsonBody(req);
        const jobId = crypto.randomUUID().slice(0, 8);
        const args = [path.join(VLOG_DIR, 'src', 'cli.js'), 'setup'];
        if (body.skipModel) args.push('--skip-model');
        if (body.model) args.push('--model', String(body.model));
        const job = {
          id: jobId,
          projectId: '__system__',
          stage: 'setup',
          mode: 'system',
          status: 'running',
          stopped: false,
          log: `[setup ${jobId}] Bắt đầu cài đặt môi trường Vlog Studio...\n`,
          startedAt: new Date().toISOString(),
        };
        jobs.set(jobId, job);
        spawnStagePromise(job, args).then(({ code }) => {
          job.status = job.stopped ? 'stopped' : code === 0 ? 'done' : 'error';
          job.exitCode = code;
          job.finishedAt = new Date().toISOString();
          pruneFinishedJobs();
        });
        return sendJson(res, 202, { ok: true, job });
      }

      // Read-only media folder browser for quick-picking source folders
      if (req.method === 'GET' && pathname === '/api/media/browse') {
        const dirParam = url.searchParams.get('dir') || '.';
        const resolved = resolveSourceRoot(dirParam);
        if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
          return sendJson(res, 400, { error: `Thư mục không tồn tại: ${resolved}` });
        }
        const entries = fs.readdirSync(resolved, { withFileTypes: true });
        const folders = [];
        for (const e of entries) {
          if (!e.isDirectory() || e.name.startsWith('.') || e.name === 'node_modules') continue;
          const full = path.join(resolved, e.name);
          const scan = scanMediaFolder(full);
          folders.push({
            name: e.name,
            path: full,
            videos: scan.videos,
            images: scan.images,
            total: scan.total,
          });
        }
        folders.sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
        return sendJson(res, 200, {
          ok: true,
          current: resolved,
          parent: path.dirname(resolved),
          scan: scanMediaFolder(resolved),
          folders,
        });
      }

      // Read-only media folder scanner
      if (req.method === 'POST' && pathname === '/api/media/scan') {
        const body = await readJsonBody(req);
        const result = scanMediaFolder(body.source || '.');
        return sendJson(res, 200, result);
      }

      // Projects list & creation
      if (req.method === 'GET' && pathname === '/api/projects') {
        return sendJson(res, 200, { projects: listProjectsSummary() });
      }

      if (req.method === 'POST' && pathname === '/api/projects') {
        const body = await readJsonBody(req);
        const title = String(body.title || '').trim();
        const id = body.id ? String(body.id).trim() : slugifyProjectId(title);
        if (!id) return sendJson(res, 400, { error: 'Cần nhập tên dự án hoặc ID hợp lệ.' });
        if (body.target && !/^\d+(\.\d+)?[ms]$/.test(String(body.target).trim())) {
          return sendJson(res, 400, { error: 'Thời lượng mục tiêu phải có dạng như 5m, 6.5m hoặc 90s.' });
        }
        const state = await runNew(id, {
          title: title || id,
          source: body.source || '.',
          style: body.style || DEFAULT_STYLE_ID,
          idea: body.idea || '',
          voice: body.voice || '',
          aspect: body.aspect || '16:9',
          target: body.target ? String(body.target).trim() : '5m',
          music: body.music || 'auto',
          force: Boolean(body.force),
        });
        if (body.challengeBrief && String(body.challengeBrief).trim()) {
          const ch = createDefaultChallenge(body.challengeBrief);
          writeChallenge(id, ch);
          writeProjectBrief(getProjectDir(id), {
            title: state.config?.title || id,
            idea: state.config?.idea || '',
            styleId: state.config?.style || DEFAULT_STYLE_ID,
            challenge: ch,
            target: state.config?.target || '',
            aspect: state.config?.aspect || '',
          });
          if (ch.parsed.requiredHashtags.length > 0) {
            const pubPath = path.join(getProjectDir(id), 'deliver', 'PUBLISH.json');
            const existingPub = readJsonIfExists(pubPath, { titles: [], thumbnailTexts: [], description: '', hashtags: [] });
            const mergedTags = normalizeHashtags([...(existingPub.hashtags || []), ...ch.parsed.requiredHashtags]);
            fs.mkdirSync(path.dirname(pubPath), { recursive: true });
            fs.writeFileSync(pubPath, JSON.stringify({ ...existingPub, hashtags: mergedTags }, null, 2) + '\n', 'utf8');
          }
        }
        return sendJson(res, 201, { ok: true, id, state });
      }

      // CIT health
      if (req.method === 'GET' && pathname === '/api/cit/health') {
        const baseUrl = getEffectiveCitBaseUrl();
        try {
          const h = await citHealth(baseUrl);
          const voices = extractVoiceIds(await citVoices(baseUrl).catch(() => []));
          return sendJson(res, 200, { ok: h.ok, baseUrl, health: h, voices });
        } catch (err) {
          return sendJson(res, 200, { ok: false, baseUrl, error: err.message, voices: [] });
        }
      }

      // Job status & stop
      const jobStopMatch = pathname.match(/^\/api\/jobs\/([a-zA-Z0-9-]+)\/stop$/);
      if (req.method === 'POST' && jobStopMatch) {
        const job = stopJob(jobStopMatch[1]);
        if (!job) return sendJson(res, 404, { error: 'Job không tồn tại' });
        return sendJson(res, 200, { ok: true, job });
      }

      const jobMatch = pathname.match(/^\/api\/jobs\/([a-zA-Z0-9-]+)$/);
      if (req.method === 'GET' && jobMatch) {
        const job = jobs.get(jobMatch[1]);
        if (!job) return sendJson(res, 404, { error: 'Job không tồn tại' });
        return sendJson(res, 200, job);
      }

      // Project media thumbnail / proxy serving (read-only)
      const mediaAssetMatch = pathname.match(/^\/api\/projects\/([a-zA-Z0-9_-]+)\/media\/([a-zA-Z0-9_-]+)\/(thumb|proxy)$/);
      if (req.method === 'GET' && mediaAssetMatch) {
        serveProjectMediaAsset(req, res, mediaAssetMatch[1], mediaAssetMatch[2], mediaAssetMatch[3]);
        return;
      }

      // Project file serving
      const fileMatch = pathname.match(/^\/api\/projects\/([a-zA-Z0-9_-]+)\/file\/(.+)$/);
      if (req.method === 'GET' && fileMatch) {
        serveProjectFile(req, res, fileMatch[1], fileMatch[2]);
        return;
      }

      // Update event title, summary, tags & segment annotations in media-index.json
      const indexUpdateMatch = pathname.match(/^\/api\/projects\/([a-zA-Z0-9_-]+)\/media-index\/update$/);
      if (req.method === 'POST' && indexUpdateMatch) {
        const id = indexUpdateMatch[1];
        const body = await readJsonBody(req);
        const indexPath = path.join(getProjectDir(id), 'media-index.json');
        if (!fs.existsSync(indexPath)) {
          return sendJson(res, 404, { error: 'Chưa có media-index.json. Chạy bước index trước.' });
        }
        const mediaIndex = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
        const ev = (mediaIndex.events || []).find((e) => e.id === body.eventId);
        if (!ev) {
          return sendJson(res, 404, { error: `Không tìm thấy sự kiện "${body.eventId}".` });
        }
        if (typeof body.title === 'string' && body.title.trim()) {
          ev.title = body.title.trim();
        }
        if (typeof body.summary === 'string') {
          ev.summary = body.summary.trim();
        }
        if (Array.isArray(body.tags)) {
          ev.tags = body.tags.map((t) => String(t || '').trim()).filter(Boolean);
        } else if (typeof body.tags === 'string') {
          ev.tags = body.tags.split(',').map((t) => t.trim()).filter(Boolean);
        }
        if (Array.isArray(body.segments)) {
          const mediaMap = new Map((mediaIndex.media || []).map((m) => [m.id, m]));
          const segMap = new Map(body.segments.map((s) => [s.id, s]));
          for (const seg of ev.segments || []) {
            const patch = segMap.get(seg.id);
            if (!patch) continue;
            const media = mediaMap.get(seg.media);
            const isImage = media?.type === 'image';
            const nextIn = patch.in !== undefined ? Number(patch.in) : Number(seg.in ?? 0);
            const nextOut = patch.out !== undefined ? Number(patch.out) : Number(seg.out ?? (media?.duration || 4));
            if (patch.in !== undefined || patch.out !== undefined) {
              if (!Number.isFinite(nextIn) || !Number.isFinite(nextOut)) {
                return sendJson(res, 400, { error: `Segment "${seg.id}": giá trị In/Out không hợp lệ.` });
              }
              if (nextIn < 0) {
                return sendJson(res, 400, { error: `Segment "${seg.id}": In không được âm.` });
              }
              if (isImage) {
                if (nextOut <= 0) {
                  return sendJson(res, 400, { error: `Segment "${seg.id}": thời lượng hiển thị ảnh phải > 0.` });
                }
              } else {
                if (nextIn >= nextOut) {
                  return sendJson(res, 400, { error: `Segment "${seg.id}": In (${nextIn}s) phải nhỏ hơn Out (${nextOut}s).` });
                }
                if (media?.duration && nextOut > Number(media.duration) + 0.15) {
                  return sendJson(res, 400, {
                    error: `Segment "${seg.id}": Out (${nextOut}s) vượt quá độ dài gốc (${Number(media.duration).toFixed(1)}s).`,
                  });
                }
              }
              seg.in = Number(nextIn.toFixed(3));
              seg.out = Number(nextOut.toFixed(3));
            }
            if (typeof patch.label === 'string') seg.label = patch.label;
            if (typeof patch.notes === 'string') seg.notes = patch.notes;
            if (typeof patch.speech === 'boolean') seg.speech = patch.speech;
            if (typeof patch.introCandidate === 'boolean') seg.introCandidate = patch.introCandidate;
            if (typeof patch.excluded === 'boolean') seg.excluded = patch.excluded;
          }
        }
        fs.writeFileSync(indexPath, JSON.stringify(mediaIndex, null, 2) + '\n', 'utf8');
        appendRun(id, {
          stage: 'index:annotate',
          actor: 'user',
          mode: 'ui',
          status: 'ok',
          checks: { eventId: ev.id, segments: ev.segments?.length || 0 },
          notes: `Cập nhật đánh dấu nội dung sự kiện ${ev.id} (${ev.title})`,
        });
        return sendJson(res, 200, { ok: true, eventId: ev.id });
      }

      // Project detail & deletion (deletes only vlog/projects/<id>, NEVER source media)
      const projMatch = pathname.match(/^\/api\/projects\/([a-zA-Z0-9_-]+)$/);
      if (req.method === 'GET' && projMatch) {
        return sendJson(res, 200, getProjectDetail(projMatch[1]));
      }
      if (req.method === 'DELETE' && projMatch) {
        const id = projMatch[1];
        const dir = getProjectDir(id);
        if (!fs.existsSync(path.join(dir, 'state.json'))) {
          return sendJson(res, 404, { error: `Project "${id}" không tồn tại.` });
        }
        const active = getActiveJobForProject(id);
        if (active) {
          return sendJson(res, 409, { error: `Không thể xóa khi tác vụ (${active.stage}) đang chạy.` });
        }
        fs.rmSync(dir, { recursive: true, force: true });
        return sendJson(res, 200, { ok: true, id });
      }

      // Update project config (title, style, idea, voice, aspect, target, source, music)
      const configMatch = pathname.match(/^\/api\/projects\/([a-zA-Z0-9_-]+)\/config$/);
      if (req.method === 'PATCH' && configMatch) {
        const id = configMatch[1];
        const body = await readJsonBody(req);
        const state = readProjectState(id);
        const nextConfig = { ...state.config };
        if (typeof body.title === 'string' && body.title.trim()) nextConfig.title = body.title.trim();
        if (typeof body.style === 'string' && body.style.trim()) nextConfig.style = getStylePreset(body.style).id;
        if (typeof body.idea === 'string') nextConfig.idea = body.idea;
        if (typeof body.voice === 'string') nextConfig.voice = body.voice;
        if (typeof body.aspect === 'string' && ['16:9', '9:16', 'both'].includes(body.aspect)) nextConfig.aspect = body.aspect;
        if (typeof body.target === 'string' && body.target.trim()) {
          const t = body.target.trim();
          if (!/^\d+(\.\d+)?[ms]$/.test(t)) {
            return sendJson(res, 400, { error: 'Thời lượng mục tiêu phải có dạng như 5m, 6.5m hoặc 90s.' });
          }
          nextConfig.target = t;
        }
        if (typeof body.music === 'string' && body.music.trim()) {
          nextConfig.music = body.music.trim();
        }
        if (typeof body.source === 'string' && body.source.trim()) {
          const resolved = resolveSourceRoot(body.source.trim());
          if (!fs.existsSync(resolved)) {
            return sendJson(res, 400, { error: `Thư mục nguồn không tồn tại: ${resolved}` });
          }
          nextConfig.source = body.source.trim();
          nextConfig.sourceRoot = resolved;
        }
        state.config = nextConfig;
        writeProjectState(id, state);
        writeProjectBrief(getProjectDir(id), {
          title: nextConfig.title || id,
          idea: nextConfig.idea || '',
          styleId: nextConfig.style || DEFAULT_STYLE_ID,
          challenge: readChallenge(id),
          target: nextConfig.target || '',
          aspect: nextConfig.aspect || '',
        });
        return sendJson(res, 200, { ok: true, state });
      }

      // Edit & validate cues.json directly from UI
      const cuesMatch = pathname.match(/^\/api\/projects\/([a-zA-Z0-9_-]+)\/cues$/);
      if (req.method === 'POST' && cuesMatch) {
        const id = cuesMatch[1];
        const body = await readJsonBody(req);
        if (!Array.isArray(body.cues)) {
          return sendJson(res, 400, { error: 'Trường "cues" phải là một mảng.' });
        }
        const cueErrors = [];
        const cueWarnings = [];
        for (let i = 0; i < body.cues.length; i++) {
          const cue = body.cues[i];
          if (!cue || typeof cue !== 'object') {
            cueErrors.push(`Dòng cue #${i + 1} không hợp lệ.`);
            continue;
          }
          const cueLabel = `Cue ${cue.n ?? i + 1}`;
          const isSilent = Boolean(cue.silent);
          const text = String(cue.text || '').trim();
          if (isSilent) {
            if (cue.seconds !== undefined && Number(cue.seconds) <= 0) {
              cueWarnings.push(`${cueLabel} (NAT): thời lượng phải > 0s.`);
            }
          } else {
            if (!text) {
              cueErrors.push(`${cueLabel}: thiếu lời đọc.`);
            } else {
              const textNoTags = text.replace(/\[[^\]]+\]/g, '');
              const digitMatch = textNoTags.match(/\d+[^\s]*/);
              if (digitMatch) {
                cueErrors.push(`${cueLabel}: còn chứa chữ số ("${digitMatch[0]}"), cần viết bằng chữ.`);
              }
              const tagErrs = validateVoiceTags(text, { supportsEmotions: true });
              for (const te of tagErrs) cueErrors.push(`${cueLabel}: ${te}`);
              const wordCount = textNoTags.trim().split(/\s+/).filter(Boolean).length;
              if (wordCount > 35) {
                cueWarnings.push(`${cueLabel}: câu khá dài (${wordCount} từ, khuyên <= 35 từ).`);
              }
            }
          }
          if (cue.prosody && !PROSODY_PRESETS[cue.prosody]) {
            cueWarnings.push(`${cueLabel}: prosody "${cue.prosody}" chưa có trong danh sách chuẩn, sẽ fallback về natural khi đọc.`);
          }
        }
        if (body.strict && cueErrors.length > 0) {
          return sendJson(res, 400, { error: cueErrors[0], errors: cueErrors, warnings: cueWarnings });
        }
        if (body.validateOnly) {
          return sendJson(res, 200, {
            ok: cueErrors.length === 0,
            errors: cueErrors,
            warnings: cueWarnings,
          });
        }
        const cuesPath = path.join(getProjectDir(id), 'cues.json');
        fs.writeFileSync(cuesPath, JSON.stringify(body.cues, null, 2) + '\n', 'utf8');
        appendRun(id, {
          stage: 'script:edit-cues',
          actor: 'user',
          mode: 'ui',
          status: 'ok',
          checks: { cues: body.cues.length, errors: cueErrors.length, warnings: cueWarnings.length },
          notes: 'Người dùng chỉnh sửa trực tiếp cues.json trên UI',
        });
        return sendJson(res, 200, {
          ok: true,
          count: body.cues.length,
          validation: {
            ok: cueErrors.length === 0,
            errors: cueErrors,
            warnings: cueWarnings,
          },
        });
      }

      // Edit pronounce.json directly from UI
      const pronounceMatch = pathname.match(/^\/api\/projects\/([a-zA-Z0-9_-]+)\/pronounce$/);
      if (req.method === 'POST' && pronounceMatch) {
        const id = pronounceMatch[1];
        const body = await readJsonBody(req);
        if (!body.pronounce || typeof body.pronounce !== 'object' || Array.isArray(body.pronounce)) {
          return sendJson(res, 400, { error: 'Trường "pronounce" phải là object key -> giá trị phiên âm.' });
        }
        const cleaned = {};
        for (const [k, v] of Object.entries(body.pronounce)) {
          const key = String(k || '').trim();
          const val = String(v || '').trim();
          if (!key) continue;
          if (!val) {
            return sendJson(res, 400, { error: `Từ "${key}" thiếu phiên âm.` });
          }
          cleaned[key] = val;
        }
        const pronouncePath = path.join(getProjectDir(id), 'pronounce.json');
        fs.writeFileSync(pronouncePath, JSON.stringify(cleaned, null, 2) + '\n', 'utf8');
        appendRun(id, {
          stage: 'script:edit-pronounce',
          actor: 'user',
          mode: 'ui',
          status: 'ok',
          checks: { entries: Object.keys(cleaned).length },
          notes: 'Người dùng cập nhật từ điển phát âm pronounce.json',
        });
        return sendJson(res, 200, { ok: true, pronounce: cleaned });
      }

      // Preview single cue audio via CIT Voice Studio
      const previewCueMatch = pathname.match(/^\/api\/projects\/([a-zA-Z0-9_-]+)\/cit\/preview-cue$/);
      if (req.method === 'POST' && previewCueMatch) {
        const id = previewCueMatch[1];
        const body = await readJsonBody(req);
        const state = readProjectState(id);
        const pronounce = readJsonIfExists(path.join(getProjectDir(id), 'pronounce.json'), {});
        const baseUrl = getEffectiveCitBaseUrl();
        const voices = extractVoiceIds(await citVoices(baseUrl));
        const voiceId = (body.voice && String(body.voice).trim()) || state.config?.voice || voices[0];
        if (!voiceId) {
          return sendJson(res, 400, { error: 'Chưa có voice_id khả dụng trên CIT.' });
        }
        const rawText = String(body.text || '').trim();
        if (!rawText) {
          return sendJson(res, 400, { error: 'Cần nhập lời đọc để nghe thử.' });
        }
        const { applyPronunciation } = await import('../voice/cit-client.js');
        const pronouncedText = applyPronunciation(rawText, pronounce);
        const preset = PROSODY_PRESETS[body.prosody] || PROSODY_PRESETS.natural;
        const gen = await citGenerate({
          baseUrl,
          text: pronouncedText,
          voiceId,
          speed: preset.speedMul,
          pitch: preset.pitch,
          language: 'vi',
          timeoutMs: 60000,
        });
        return sendJson(res, 200, {
          ok: true,
          voiceId,
          durationSeconds: gen.durationSeconds,
          sampleRate: gen.sampleRate,
          audioBase64: gen.wavBuffer.toString('base64'),
          contentType: 'audio/wav',
        });
      }

      // Approve gate (enforces stage prerequisites on all 3 gates & idempotency)
      const approveMatch = pathname.match(/^\/api\/projects\/([a-zA-Z0-9_-]+)\/approve$/);
      if (req.method === 'POST' && approveMatch) {
        const id = approveMatch[1];
        const body = await readJsonBody(req);
        const gate = body.gate;
        if (!['events', 'script', 'edit'].includes(gate)) {
          return sendJson(res, 400, { error: `Gate duyệt không hợp lệ "${gate}".` });
        }
        const curState = readProjectState(id);
        if (curState.approvals?.[gate]?.approved) {
          return sendJson(res, 200, { ok: true, state: curState, alreadyApproved: true });
        }
        const reqStage = gate === 'events' ? 'index' : gate === 'script' ? 'script' : 'edit';
        if (!(curState.completedStages || []).includes(reqStage)) {
          return sendJson(res, 400, { error: `Cần hoàn tất bước "${reqStage}" trước khi duyệt gate "${gate}".` });
        }
        const state = runApprove(id, gate);
        return sendJson(res, 200, { ok: true, state });
      }

      // Revoke / unapprove gate
      const unapproveMatch = pathname.match(/^\/api\/projects\/([a-zA-Z0-9_-]+)\/unapprove$/);
      if (req.method === 'POST' && unapproveMatch) {
        const id = unapproveMatch[1];
        const body = await readJsonBody(req);
        const gate = body.gate;
        if (!['events', 'script', 'edit'].includes(gate)) {
          return sendJson(res, 400, { error: `Gate không hợp lệ "${gate}".` });
        }
        const state = readProjectState(id);
        state.approvals[gate] = { approved: false, at: null };
        writeProjectState(id, state);
        appendRun(id, {
          stage: `unapprove:${gate}`,
          actor: 'user',
          mode: 'ui',
          status: 'ok',
          notes: `Người dùng hủy duyệt gate ${gate} để chỉnh sửa lại`,
        });
        return sendJson(res, 200, { ok: true, state });
      }

      // Resolve / update feedback status (preserves unique key when distinct 'other' records exist)
      const fbUpdateMatch = pathname.match(/^\/api\/projects\/([a-zA-Z0-9_-]+)\/feedback\/status$/);
      if (req.method === 'POST' && fbUpdateMatch) {
        const id = fbUpdateMatch[1];
        const body = await readJsonBody(req);
        const existing = safeGetLatestFeedbackByKey(id).find((f) => f.key === body.key || f.id === body.id);
        if (!existing) return sendJson(res, 404, { error: 'Không tìm thấy feedback cần cập nhật.' });
        const nextStatus = ['open', 'planned', 'applied', 'verified'].includes(body.status) ? body.status : 'verified';
        if (existing.key && existing.key.split('::').length > 2) {
          const dir = getProjectDir(id);
          const allFb = safeParseJsonl(path.join(dir, 'feedback.jsonl'));
          const record = {
            id: `fb-${String(allFb.length + 1).padStart(4, '0')}`,
            key: existing.key,
            cue: existing.cue ?? null,
            code: existing.code || 'other',
            severity: existing.severity || 'major',
            message: body.message || existing.message,
            status: nextStatus,
            recurrence: (existing.recurrence || 1) + 1,
            source: 'user',
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          };
          fs.appendFileSync(path.join(dir, 'feedback.jsonl'), JSON.stringify(record) + '\n', 'utf8');
          return sendJson(res, 200, { ok: true, feedback: record });
        }
        const rec = appendFeedback(id, {
          cue: existing.cue,
          code: existing.code,
          severity: existing.severity,
          message: body.message || existing.message,
          status: nextStatus,
          source: 'user',
        });
        return sendJson(res, 200, { ok: true, feedback: rec });
      }

      // Add feedback (avoids silent collision for distinct 'other' messages on the same cue)
      const fbMatch = pathname.match(/^\/api\/projects\/([a-zA-Z0-9_-]+)\/feedback$/);
      if (req.method === 'POST' && fbMatch) {
        const id = fbMatch[1];
        const body = await readJsonBody(req);
        const cueVal = body.cue !== null && body.cue !== undefined && body.cue !== '' ? Number(body.cue) : null;
        if (cueVal !== null && (!Number.isInteger(cueVal) || cueVal < 1)) {
          return sendJson(res, 400, { error: 'Số Cue phải là số nguyên >= 1 hoặc để trống (toàn video).' });
        }
        const code = body.code || 'other';
        const severity = body.severity || 'major';
        const message = String(body.message || '').trim();
        if (!message) {
          return sendJson(res, 400, { error: 'Cần nhập nội dung feedback.' });
        }
        if (code === 'other') {
          const existingSame = safeGetLatestFeedbackByKey(id).find(
            (f) => (f.cue ?? null) === cueVal && f.code === 'other' && f.message !== message
          );
          if (existingSame) {
            const dir = getProjectDir(id);
            fs.mkdirSync(dir, { recursive: true });
            const allFb = safeParseJsonl(path.join(dir, 'feedback.jsonl'));
            const fbId = `fb-${String(allFb.length + 1).padStart(4, '0')}`;
            const record = {
              id: fbId,
              key: `${cueVal ?? 'global'}::other::${fbId}`,
              cue: cueVal,
              code: 'other',
              severity: ['blocker', 'major', 'minor'].includes(severity) ? severity : 'major',
              message,
              status: 'open',
              recurrence: 1,
              source: 'user',
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            };
            fs.appendFileSync(path.join(dir, 'feedback.jsonl'), JSON.stringify(record) + '\n', 'utf8');
            return sendJson(res, 200, { ok: true, feedback: record });
          }
        }
        const rec = runFeedback(id, { ...body, cue: cueVal, code, severity, message });
        return sendJson(res, 200, { ok: true, feedback: rec });
      }

      // Save challenge brief, submissions, manualChecks, and evaluation
      const challengeMatch = pathname.match(/^\/api\/projects\/([a-zA-Z0-9_-]+)\/challenge$/);
      if (req.method === 'POST' && challengeMatch) {
        const id = challengeMatch[1];
        const body = await readJsonBody(req);
        const current = readChallenge(id) || createDefaultChallenge('');
        const nextParsed = { ...current.parsed, ...(body.parsed || {}) };
        if (Array.isArray(nextParsed.requiredHashtags)) {
          nextParsed.requiredHashtags = normalizeHashtags(nextParsed.requiredHashtags);
        }
        const next = {
          ...current,
          ...body,
          parsed: nextParsed,
          manualChecks: { ...(current.manualChecks || { commentPosted: false }), ...(body.manualChecks || {}) },
          evaluation: clampChallengeEvaluation(body.evaluation || {}, current.evaluation || {}),
        };
        if (Array.isArray(body.submissions) && body.status === undefined) {
          const dir = getProjectDir(id);
          const hasRender =
            fs.existsSync(path.join(dir, 'render', `${id}.mp4`)) ||
            fs.existsSync(path.join(dir, 'render', `${id}-9x16.mp4`));
          next.status = recomputeChallengeStatus(next, { hasRender });
        }
        const saved = writeChallenge(id, next);
        const state = readProjectState(id);
        writeProjectBrief(getProjectDir(id), {
          title: state.config?.title || id,
          idea: state.config?.idea || '',
          styleId: state.config?.style || DEFAULT_STYLE_ID,
          challenge: saved,
          target: state.config?.target || '',
          aspect: state.config?.aspect || '',
        });
        if (body.syncHashtags && saved.parsed?.requiredHashtags?.length) {
          const pubPath = path.join(getProjectDir(id), 'deliver', 'PUBLISH.json');
          const existingPub = readJsonIfExists(pubPath, { titles: [], thumbnailTexts: [], description: '', hashtags: [] });
          const mergedTags = normalizeHashtags([...(existingPub.hashtags || []), ...saved.parsed.requiredHashtags]);
          fs.mkdirSync(path.dirname(pubPath), { recursive: true });
          fs.writeFileSync(pubPath, JSON.stringify({ ...existingPub, hashtags: mergedTags }, null, 2) + '\n', 'utf8');
        }
        return sendJson(res, 200, { ok: true, challenge: saved });
      }

      // Save publish metadata (normalizes hashtags, titles, thumbnailTexts)
      const pubMatch = pathname.match(/^\/api\/projects\/([a-zA-Z0-9_-]+)\/publish$/);
      if (req.method === 'POST' && pubMatch) {
        const body = await readJsonBody(req);
        const normalized = {
          titles: Array.isArray(body.titles) ? body.titles.map((t) => String(t || '').trim()).filter(Boolean) : [],
          thumbnailTexts: Array.isArray(body.thumbnailTexts)
            ? body.thumbnailTexts.map((t) => String(t || '').trim()).filter(Boolean)
            : [],
          description: typeof body.description === 'string' ? body.description : '',
          hashtags: normalizeHashtags(body.hashtags || []),
        };
        const pubPath = path.join(getProjectDir(pubMatch[1]), 'deliver', 'PUBLISH.json');
        fs.mkdirSync(path.dirname(pubPath), { recursive: true });
        fs.writeFileSync(pubPath, JSON.stringify(normalized, null, 2) + '\n', 'utf8');
        return sendJson(res, 200, { ok: true, publish: normalized });
      }

      // Run full pipeline
      const runAllMatch = pathname.match(/^\/api\/projects\/([a-zA-Z0-9_-]+)\/run-all$/);
      if (req.method === 'POST' && runAllMatch) {
        const body = await readJsonBody(req);
        const active = getActiveJobForProject(runAllMatch[1]);
        if (active) {
          return sendJson(res, 409, { error: `Đang có tác vụ (${active.stage}) chạy cho dự án này.`, job: active });
        }
        const job = startFullPipelineJob(runAllMatch[1], body);
        return sendJson(res, 202, { ok: true, job });
      }

      // Run single stage
      const runMatch = pathname.match(/^\/api\/projects\/([a-zA-Z0-9_-]+)\/run$/);
      if (req.method === 'POST' && runMatch) {
        const body = await readJsonBody(req);
        if (!STAGES.includes(body.stage)) {
          return sendJson(res, 400, { error: `Stage không hợp lệ: ${body.stage}` });
        }
        const active = getActiveJobForProject(runMatch[1]);
        if (active) {
          return sendJson(res, 409, { error: `Đang có tác vụ (${active.stage}) chạy cho dự án này.`, job: active });
        }
        const job = startStageJob(runMatch[1], body);
        return sendJson(res, 202, { ok: true, job });
      }

      res.writeHead(404);
      res.end('Not found');
    } catch (err) {
      sendJson(res, 400, { error: err.message });
    }
  });
}

export async function runUiServer({ port = 4173 } = {}) {
  const server = createUiServer();
  await new Promise((resolve) => server.listen(Number(port), '127.0.0.1', resolve));
  const actualPort = server.address().port;
  console.log(`Vlog Studio UI đang chạy tại http://127.0.0.1:${actualPort} (chỉ lắng nghe localhost)`);
  console.log('Nhấn Ctrl+C để dừng.');
  return server;
}
