import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getProjectDir } from '../utils/paths.js';
import { appendFeedback, appendRun, getOpenBlockingFeedback, markStageDone, readProjectState } from '../utils/state.js';
import { buildEdlFromPlan } from '../edit/edl-builder.js';
import { runVerify } from './verify.js';
import { invokeAgentStage } from '../agents/adapter.js';

export const QA_FINDING_CODES = new Set([
  'text-overflow',
  'overlap',
  'unreadable',
  'covers-face',
  'bad-crop',
  'black-bars',
  'jump-cut',
  'shaky',
  'exposure',
  'off-story',
  'repetitive',
  'other',
]);

export function buildQaPacket(id) {
  const projectDir = getProjectDir(id);
  const tmpDir = path.join(os.tmpdir(), `vlog-qa-${id}`);
  fs.mkdirSync(tmpDir, { recursive: true });

  const scriptPath = path.join(projectDir, 'script.md');
  const timingPath = path.join(projectDir, 'voice', 'voice.timing.json');
  const verifyPath = path.join(projectDir, 'qa', 'auto', 'verify-report.json');
  const qaAutoDir = path.join(projectDir, 'qa', 'auto');

  const scriptText = fs.existsSync(scriptPath) ? fs.readFileSync(scriptPath, 'utf8') : '';
  const qaCriteriaMatch = scriptText.match(/## Tiêu chí QA[\s\S]*$/);
  const voiceTiming = fs.existsSync(timingPath) ? JSON.parse(fs.readFileSync(timingPath, 'utf8')) : { cues: [] };
  const verifyReport = fs.existsSync(verifyPath) ? JSON.parse(fs.readFileSync(verifyPath, 'utf8')) : {};

  // Copy QA PNGs to temp packet so read-only QA agent stays outside vlog/
  const images = [];
  if (fs.existsSync(qaAutoDir)) {
    for (const f of fs.readdirSync(qaAutoDir).sort()) {
      if (f.endsWith('.png')) {
        const dest = path.join(tmpDir, f);
        fs.copyFileSync(path.join(qaAutoDir, f), dest);
        images.push(dest);
      }
    }
  }

  const packet = {
    projectId: id,
    createdAt: new Date().toISOString(),
    qaCriteria: qaCriteriaMatch ? qaCriteriaMatch[0] : 'Kiểm tra chữ, safe zone, không viền đen, khớp nội dung.',
    verifySummary: { ok: verifyReport.ok, errors: verifyReport.errors || [], warnings: verifyReport.warnings || [] },
    openBlockingFeedback: getOpenBlockingFeedback(id),
    cues: voiceTiming.cues.map((c) => ({ n: c.n, section: c.section, text: c.text, silent: c.silent, frames: c.frames })),
    images,
    allowedCodes: [...QA_FINDING_CODES],
  };

  const packetPath = path.join(tmpDir, 'qa-packet.json');
  fs.writeFileSync(packetPath, JSON.stringify(packet, null, 2) + '\n', 'utf8');
  return { tmpDir, packetPath, packet };
}

export function ingestQaFindings(id, findings = []) {
  const recorded = [];
  for (const f of findings) {
    const code = QA_FINDING_CODES.has(f.code) ? f.code : 'other';
    const severity = ['blocker', 'major', 'minor'].includes(f.severity) ? f.severity : 'minor';
    const rec = appendFeedback(id, {
      cue: f.cue ?? null,
      code,
      severity,
      message: f.message || '',
      status: 'open',
      source: 'qa-agent',
    });
    recorded.push(rec);
  }
  return recorded;
}

export async function runEditStage(id, opts = {}) {
  const startedAt = new Date().toISOString();
  const state = readProjectState(id);
  const projectDir = getProjectDir(id);

  const mediaIndex = JSON.parse(fs.readFileSync(path.join(projectDir, 'media-index.json'), 'utf8'));
  const shotsPlan = JSON.parse(fs.readFileSync(path.join(projectDir, 'shots.plan.json'), 'utf8'));
  const voiceTiming = JSON.parse(fs.readFileSync(path.join(projectDir, 'voice', 'voice.timing.json'), 'utf8'));

  const edlPath = path.join(projectDir, 'edl.json');
  if (!fs.existsSync(edlPath) || opts.regenerate) {
    const edl = buildEdlFromPlan({
      mediaIndex,
      shotsPlan,
      voiceTiming,
      width: 1920,
      height: 1080,
      fps: state.config.fps || 30,
    });
    fs.writeFileSync(edlPath, JSON.stringify(edl, null, 2) + '\n', 'utf8');
    console.log(`[edit] Đã tạo ${edlPath} (${edl.clips.length} clip, ${edl.overlays.length} overlay, ${edl.duration} frame).`);
  }

  // Run verify + QA frame generation
  const verifyRes = await runVerify(id, { skipFrames: Boolean(opts['skip-frames']) });
  if (!verifyRes.ok) {
    throw new Error(`Verify EDL thất bại với ${verifyRes.errors.length} lỗi.`);
  }

  // Build isolated read-only QA packet outside vlog/
  const { tmpDir, packetPath } = buildQaPacket(id);
  if (opts['run-qa-agent']) {
    const qaRes = await invokeAgentStage({
      projectId: id,
      stage: 'qa-visual',
      readOnly: true,
      cwd: tmpDir,
      autoInvoke: true,
      prompt: `Bạn là QA thị giác độc lập (chỉ đọc). Đọc ${packetPath} và xem các ảnh QA trong ${tmpDir}. Trả về mảng JSON các finding dạng [{"cue": 1, "code": "...", "severity": "blocker|major|minor", "message": "..."}]. Nếu đạt hết trả [].`,
    });
    const jsonMatch = qaRes.text.match(/\[[\s\S]*\]/);
    if (jsonMatch) {
      const parsed = JSON.parse(jsonMatch[0]);
      ingestQaFindings(id, parsed);
    }
  }

  markStageDone(id, 'edit');
  appendRun(id, {
    stage: 'edit',
    actor: 'runner',
    startedAt,
    finishedAt: new Date().toISOString(),
    status: 'ok',
    checks: { verifyOk: verifyRes.ok, qaFrames: verifyRes.qaFiles.length, openBlocking: getOpenBlockingFeedback(id).length },
    artifacts: ['edl.json', 'qa/auto/index.html', 'qa/auto/verify-report.json'],
    notes: `QA packet sẵn sàng tại ${packetPath}`,
  });

  console.log(`[edit] Hoàn tất. Xem lưới ảnh QA tại ${path.join(projectDir, 'qa', 'auto', 'index.html')} | QA packet: ${packetPath}`);
  return { ok: true, verifyRes, packetPath };
}
