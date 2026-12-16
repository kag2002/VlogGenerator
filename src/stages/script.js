import fs from 'node:fs';
import path from 'node:path';
import { getProjectDir } from '../utils/paths.js';
import { appendRun, markStageDone, readProjectState } from '../utils/state.js';
import { renderPlanContactSheets, validatePlan } from './plan-check.js';
import { runVoiceCheck } from './voice.js';
import { invokeAgentStage } from '../agents/adapter.js';

export async function runScriptStage(id, opts = {}) {
  const startedAt = new Date().toISOString();
  readProjectState(id);
  const projectDir = getProjectDir(id);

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

  if (!fs.existsSync(cuesPath) || !fs.existsSync(shotsPath) || opts.regenerate) {
    const res = await invokeAgentStage({
      projectId: id,
      stage: 'script',
      readOnly: false,
      prompt: `Đọc vlog/.agents/skills/make-vlog/SKILL.md và projects/${id}/media-index.json. Tạo script.md, cues.json, shots.plan.json và pronounce.json trong projects/${id}/.`,
    });
    if (res.mode === 'manual') {
      console.log('[script] Chưa có cues.json/shots.plan.json. Dùng prompt trên cho agent rồi chạy lại stage "script" để chạy gate.');
      return { ok: false, manual: true };
    }
  }

  const cues = JSON.parse(fs.readFileSync(cuesPath, 'utf8'));
  const shotsPlan = JSON.parse(fs.readFileSync(shotsPath, 'utf8'));
  const pronounce = fs.existsSync(pronouncePath) ? JSON.parse(fs.readFileSync(pronouncePath, 'utf8')) : {};

  // Gate 1: plan-check
  const check = validatePlan({ mediaIndex, cues, shotsPlan, pronounce });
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
