import fs from 'node:fs';
import path from 'node:path';
import { getProjectDir } from '../utils/paths.js';
import { appendRun, markStageDone, readProjectState } from '../utils/state.js';
import { renderPlanContactSheets, validatePlan } from './plan-check.js';
import { runVoiceCheck } from './voice.js';
import { invokeAgentStage } from '../agents/adapter.js';
import { getStylePreset } from '../styles/presets.js';
import { readChallenge } from '../challenge/challenge.js';

export async function runScriptStage(id, opts = {}) {
  const startedAt = new Date().toISOString();
  const state = readProjectState(id);
  const projectDir = getProjectDir(id);
  const stylePreset = getStylePreset(state.config?.style);

  const indexPath = path.join(projectDir, 'media-index.json');
  const ingestPath = path.join(projectDir, 'ingest.json');
  if (!fs.existsSync(indexPath)) {
    throw new Error(`Chưa có media-index.json. Chạy stage "index" trước.`);
  }
  const mediaIndex = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
  const ingestData = fs.existsSync(ingestPath) ? JSON.parse(fs.readFileSync(ingestPath, 'utf8')) : null;

  const cuesPath = path.join(projectDir, 'cues.json');
  const shotsPath = path.join(projectDir, 'shots.plan.json');
  const pronouncePath = path.join(projectDir, 'pronounce.json');
  const scriptPath = path.join(projectDir, 'script.md');
  const briefPath = path.join(projectDir, 'brief.md');
  const challenge = readChallenge(id);

  if (!fs.existsSync(cuesPath) || !fs.existsSync(shotsPath) || opts.regenerate) {
    const ideaNote = state.config?.idea ? ` Ý tưởng người dùng: "${state.config.idea}".` : '';
    const briefNote = fs.existsSync(briefPath) ? ` và projects/${id}/brief.md` : '';
    let challengeNote = '';
    if (challenge?.parsed) {
      const cp = challenge.parsed;
      const parts = [];
      if (cp.title) parts.push(`Challenge: "${cp.title}"`);
      if (cp.deadline) parts.push(`Deadline: ${cp.deadline}`);
      if (cp.format) parts.push(`Hình thức: ${cp.format}`);
      if (cp.objectives?.length) parts.push(`Mục tiêu: ${cp.objectives.join('; ')}`);
      if (cp.angles?.length) parts.push(`Góc kể: ${cp.angles.slice(0, 4).join('; ')}`);
      if (cp.requiredHashtags?.length) parts.push(`Hashtag: ${cp.requiredHashtags.join(' ')}`);
      if (cp.mandatoryComment) parts.push(`CTA bắt buộc: ${cp.mandatoryComment}`);
      if (parts.length) {
        challengeNote = ` Đề bài BTC (projects/${id}/challenge.json): ${parts.join(' | ')}.`;
      }
    }
    const excludedCount = (mediaIndex.events || []).reduce(
      (acc, ev) => acc + (ev.segments || []).filter((s) => s.excluded).length,
      0
    );
    const excludedNote = excludedCount > 0
      ? ` Lưu ý: tuyệt đối BỎ QUA ${excludedCount} segment đang có "excluded": true trong media-index.json.`
      : ' Bỏ qua mọi segment có "excluded": true trong media-index.json.';
    const res = await invokeAgentStage({
      projectId: id,
      stage: 'script',
      readOnly: false,
      autoInvoke: Boolean(opts.autoInvoke || process.env.VLOG_AUTO_AGENT === '1'),
      prompt: `Đọc vlog/.agents/skills/make-vlog/SKILL.md, projects/${id}/media-index.json${briefNote}. Áp dụng phong cách "${stylePreset.name}" (${stylePreset.scriptGuidance.tone} Nhịp: ${stylePreset.scriptGuidance.pacing} Prosody mặc định: ${stylePreset.scriptGuidance.prosodyDefault}).${ideaNote}${challengeNote}${excludedNote} Tạo script.md, cues.json, shots.plan.json và pronounce.json trong projects/${id}/.`,
    });
    if (res.mode === 'manual') {
      console.log('[script] Chưa có cues.json/shots.plan.json. Dùng prompt trên cho agent rồi chạy lại stage "script" để chạy gate.');
      return { ok: false, manual: true };
    }
  }

  const cues = JSON.parse(fs.readFileSync(cuesPath, 'utf8'));
  const shotsPlan = JSON.parse(fs.readFileSync(shotsPath, 'utf8'));
  const pronounce = fs.existsSync(pronouncePath) ? JSON.parse(fs.readFileSync(pronouncePath, 'utf8')) : {};

  // Gate 1: plan-check + excluded segment guard
  const check = validatePlan({ mediaIndex, cues, shotsPlan, pronounce });
  const excludedSegIds = new Set();
  for (const ev of mediaIndex.events || []) {
    for (const seg of ev.segments || []) {
      if (seg.excluded) excludedSegIds.add(seg.id);
    }
  }
  for (const [cueKey, planned] of Object.entries(shotsPlan?.cues || {})) {
    for (const sh of planned || []) {
      if (excludedSegIds.has(sh.segment)) {
        check.errors.push(`Cue ${cueKey}: segment "${sh.segment}" đang bị đánh dấu excluded=true trong media-index.json.`);
      }
    }
  }
  check.ok = check.errors.length === 0;
  for (const w of check.warnings) console.log(`[plan-check WARN] ${w}`);
  if (!check.ok) {
    for (const e of check.errors) console.error(`[plan-check FAIL] ${e}`);
    appendRun(id, {
      stage: 'script:plan-check',
      actor: 'runner',
      startedAt,
      finishedAt: new Date().toISOString(),
      status: 'error',
      checks: { errors: check.errors.length, warnings: check.warnings.length },
      notes: check.errors.slice(0, 3).join('; '),
    });
    throw new Error(`plan-check thất bại với ${check.errors.length} lỗi.`);
  }

  // Contact sheets for human review
  const sheets = await renderPlanContactSheets(id, { mediaIndex, ingestData, cues, shotsPlan });

  // Gate 1b: voice --check (non-blocking if CIT offline unless strict)
  const voiceCheck = await runVoiceCheck(id, opts);

  markStageDone(id, 'script');
  appendRun(id, {
    stage: 'script',
    actor: 'runner',
    startedAt,
    finishedAt: new Date().toISOString(),
    status: 'ok',
    checks: {
      cues: cues.length,
      planWarnings: check.warnings.length,
      voiceCheckOk: voiceCheck.ok,
      planSheets: sheets.length,
    },
    artifacts: [
      fs.existsSync(scriptPath) ? 'script.md' : null,
      'cues.json',
      'shots.plan.json',
      'pronounce.json',
      ...sheets.map((s) => path.relative(projectDir, s)),
    ].filter(Boolean),
  });

  console.log(`[script] plan-check XANH (${cues.length} cue, ${sheets.length} plan contact sheet).`);
  return { ok: true, check, voiceCheck, sheets };
}
