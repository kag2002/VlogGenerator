import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { PROJECTS_DIR, VLOG_DIR, getCitBaseUrl, getProjectDir } from '../utils/paths.js';
import {
  STAGES,
  getLatestFeedbackByKey,
  getOpenBlockingFeedback,
  readProjectState,
  readRuns,
} from '../utils/state.js';
import { runApprove, runFeedback } from '../commands/status.js';
import { citHealth, citVoices, extractVoiceIds } from '../voice/cit-client.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const INDEX_HTML_PATH = path.join(__dirname, 'index.html');

const jobs = new Map();

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (c) => {
      raw += c;
      if (raw.length > 1024 * 1024) reject(new Error('Payload quá lớn'));
    });
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch (err) {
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
      list.push({
        id: e.name,
        title: state.config?.title || e.name,
        target: state.config?.target || '',
        aspect: state.config?.aspect || '16:9',
        voice: state.config?.voice || '',
        completedStages: state.completedStages || [],
        approvals: state.approvals,
        openBlocking: getOpenBlockingFeedback(e.name).length,
        hasRender: fs.existsSync(mp4),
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
  const cues = readJsonIfExists(path.join(dir, 'cues.json'), []);
  const voiceTiming = readJsonIfExists(path.join(dir, 'voice', 'voice.timing.json'));
  const verifyReport = readJsonIfExists(path.join(dir, 'qa', 'auto', 'verify-report.json'));
  const feedback = getLatestFeedbackByKey(id);
  const runs = readRuns(id).slice(-25).reverse();

  const ingestSheets = listDirFiles(path.join(dir, 'qa', 'ingest'), ['.jpg', '.png']).map((f) => `qa/ingest/${f}`);
  const planSheets = listDirFiles(path.join(dir, 'qa', 'plan'), ['.jpg', '.png']).map((f) => `qa/plan/${f}`);
  const qaAutoPngs = listDirFiles(path.join(dir, 'qa', 'auto'), ['.png']).map((f) => `qa/auto/${f}`);
  const final16x9 = listDirFiles(path.join(dir, 'qa', 'final', '16x9'), ['.png']).map((f) => `qa/final/16x9/${f}`);

  const renderMp4 = fs.existsSync(path.join(dir, 'render', `${id}.mp4`)) ? `render/${id}.mp4` : null;
  const render9x16 = fs.existsSync(path.join(dir, 'render', `${id}-9x16.mp4`)) ? `render/${id}-9x16.mp4` : null;
  const chaptersPath = path.join(dir, 'deliver', 'chapters.txt');
  const descPath = path.join(dir, 'deliver', 'DESCRIPTION.md');
  const publishPath = path.join(dir, 'deliver', 'PUBLISH.json');
  const bgmPath = path.join(dir, 'music', 'vlog-upbeat-bgm.wav');

  return {
    id,
    stages: STAGES,
    state,
    events: (mediaIndex?.events || []).map((e) => ({
      id: e.id,
      title: e.title,
      start: e.start,
      segmentCount: e.segments?.length || 0,
      summary: e.summary,
    })),
    mediaCount: mediaIndex?.media?.length || 0,
    cues,
    voiceTiming,
    verifyReport,
    feedback,
    openBlocking: getOpenBlockingFeedback(id).length,
    runs,
    ingestSheets,
    planSheets,
    qaAutoPngs,
    final16x9,
    renderMp4,
    render9x16,
    hasBgm: fs.existsSync(bgmPath),
    chapters: fs.existsSync(chaptersPath) ? fs.readFileSync(chaptersPath, 'utf8') : '',
    description: fs.existsSync(descPath) ? fs.readFileSync(descPath, 'utf8') : '',
    publish: readJsonIfExists(publishPath),
  };
}

function serveProjectFile(req, res, id, relPath) {
  const projectDir = path.resolve(getProjectDir(id));
  const absPath = path.resolve(projectDir, relPath);
  if (!absPath.startsWith(projectDir + path.sep) || !fs.existsSync(absPath)) {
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
    '.wav': 'audio/wav',
    '.mp3': 'audio/mpeg',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.srt': 'text/plain; charset=utf-8',
    '.txt': 'text/plain; charset=utf-8',
    '.md': 'text/plain; charset=utf-8',
  };
  const mime = mimeMap[ext] || 'application/octet-stream';
  const range = req.headers.range;
  if (range) {
    const [s, e] = range.replace(/bytes=/, '').split('-');
    const start = parseInt(s, 10);
    const end = e ? parseInt(e, 10) : stat.size - 1;
    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${stat.size}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': end - start + 1,
      'Content-Type': mime,
    });
    fs.createReadStream(absPath, { start, end }).pipe(res);
  } else {
    res.writeHead(200, {
      'Content-Length': stat.size,
      'Content-Type': mime,
      'Accept-Ranges': 'bytes',
    });
    fs.createReadStream(absPath).pipe(res);
  }
}

function startStageJob(id, { stage, aspect = '16:9', useBgm = true }) {
  const jobId = crypto.randomUUID().slice(0, 8);
  const args = [path.join(VLOG_DIR, 'src', 'cli.js'), 'run', id, '--stage', stage];
  if (stage === 'render') {
    args.push('--aspect', aspect);
    const bgm = path.join(getProjectDir(id), 'music', 'vlog-upbeat-bgm.wav');
    if (useBgm && fs.existsSync(bgm)) args.push('--music', bgm);
  }
  if (stage === 'edit') args.push('--regenerate');

  const job = { id: jobId, projectId: id, stage, status: 'running', log: '', startedAt: new Date().toISOString() };
  jobs.set(jobId, job);

  const child = spawn(process.execPath, args, { cwd: VLOG_DIR });
  child.stdout.on('data', (d) => (job.log += d.toString('utf8')));
  child.stderr.on('data', (d) => (job.log += d.toString('utf8')));
  child.on('close', (code) => {
    job.status = code === 0 ? 'done' : 'error';
    job.exitCode = code;
    job.finishedAt = new Date().toISOString();
  });
  return job;
}

export function createUiServer() {
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const pathname = decodeURIComponent(url.pathname);

      if (req.method === 'GET' && pathname === '/') {
        const html = fs.readFileSync(INDEX_HTML_PATH, 'utf8');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html);
        return;
      }

      if (req.method === 'GET' && pathname === '/api/projects') {
        sendJson(res, 200, { projects: listProjectsSummary() });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/cit/health') {
        try {
          const h = await citHealth(getCitBaseUrl());
          const voices = extractVoiceIds(await citVoices(getCitBaseUrl()).catch(() => []));
          sendJson(res, 200, { ok: h.ok, health: h, voices });
        } catch (err) {
          sendJson(res, 200, { ok: false, error: err.message, voices: [] });
        }
        return;
      }

      const jobMatch = pathname.match(/^\/api\/jobs\/([a-zA-Z0-9-]+)$/);
      if (req.method === 'GET' && jobMatch) {
        const job = jobs.get(jobMatch[1]);
        if (!job) return sendJson(res, 404, { error: 'Job không tồn tại' });
        return sendJson(res, 200, job);
      }

      const fileMatch = pathname.match(/^\/api\/projects\/([a-zA-Z0-9_-]+)\/file\/(.+)$/);
      if (req.method === 'GET' && fileMatch) {
        serveProjectFile(req, res, fileMatch[1], fileMatch[2]);
        return;
      }

      const projMatch = pathname.match(/^\/api\/projects\/([a-zA-Z0-9_-]+)$/);
      if (req.method === 'GET' && projMatch) {
        sendJson(res, 200, getProjectDetail(projMatch[1]));
        return;
      }

      const approveMatch = pathname.match(/^\/api\/projects\/([a-zA-Z0-9_-]+)\/approve$/);
      if (req.method === 'POST' && approveMatch) {
        const body = await readJsonBody(req);
        const state = runApprove(approveMatch[1], body.gate);
        sendJson(res, 200, { ok: true, state });
        return;
      }

      const fbMatch = pathname.match(/^\/api\/projects\/([a-zA-Z0-9_-]+)\/feedback$/);
      if (req.method === 'POST' && fbMatch) {
        const body = await readJsonBody(req);
        const rec = runFeedback(fbMatch[1], body);
        sendJson(res, 200, { ok: true, feedback: rec });
        return;
      }

      const pubMatch = pathname.match(/^\/api\/projects\/([a-zA-Z0-9_-]+)\/publish$/);
      if (req.method === 'POST' && pubMatch) {
        const body = await readJsonBody(req);
        const pubPath = path.join(getProjectDir(pubMatch[1]), 'deliver', 'PUBLISH.json');
        fs.mkdirSync(path.dirname(pubPath), { recursive: true });
        fs.writeFileSync(pubPath, JSON.stringify(body, null, 2) + '\n', 'utf8');
        sendJson(res, 200, { ok: true, publish: body });
        return;
      }

      const runMatch = pathname.match(/^\/api\/projects\/([a-zA-Z0-9_-]+)\/run$/);
      if (req.method === 'POST' && runMatch) {
        const body = await readJsonBody(req);
        if (!STAGES.includes(body.stage)) {
          return sendJson(res, 400, { error: `Stage không hợp lệ: ${body.stage}` });
        }
        const job = startStageJob(runMatch[1], body);
        sendJson(res, 202, { ok: true, job });
        return;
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
