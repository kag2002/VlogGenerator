import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getProjectDir } from './paths.js';

export const STAGES = ['ingest', 'index', 'script', 'voice', 'edit', 'render', 'deliver'];

export function createInitialState(id, config) {
  const now = new Date().toISOString();
  return {
    id,
    createdAt: now,
    updatedAt: now,
    config,
    currentStage: null,
    completedStages: [],
    approvals: {
      events: { approved: false, at: null },
      script: { approved: false, at: null },
      edit: { approved: false, at: null },
    },
    lastError: null,
  };
}

export function readProjectState(id) {
  const statePath = path.join(getProjectDir(id), 'state.json');
  if (!fs.existsSync(statePath)) {
    throw new Error(`Project "${id}" không tồn tại (thiếu ${statePath}). Chạy "vlog new ${id}" trước.`);
  }
  return JSON.parse(fs.readFileSync(statePath, 'utf8'));
}

export function writeProjectState(id, state) {
  const dir = getProjectDir(id);
  fs.mkdirSync(dir, { recursive: true });
  state.updatedAt = new Date().toISOString();
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify(state, null, 2) + '\n', 'utf8');
  return state;
}

export function markStageDone(id, stage) {
  const state = readProjectState(id);
  if (!state.completedStages.includes(stage)) {
    state.completedStages.push(stage);
  }
  state.currentStage = stage;
  state.lastError = null;
  return writeProjectState(id, state);
}

export function appendRun(id, record) {
  const dir = getProjectDir(id);
  fs.mkdirSync(dir, { recursive: true });
  const full = {
    runId: record.runId || crypto.randomUUID(),
    stage: record.stage,
    actor: record.actor || 'runner',
    mode: record.mode || 'cli',
    machine: `${os.hostname()} (${process.platform}/${process.arch})`,
    model: record.model ?? null,
    startedAt: record.startedAt || new Date().toISOString(),
    finishedAt: record.finishedAt || new Date().toISOString(),
    status: record.status || 'ok',
    checks: record.checks || {},
    artifacts: record.artifacts || [],
    tokens: record.tokens ?? null,
    cost: record.cost ?? null,
    notes: record.notes || '',
  };
  fs.appendFileSync(path.join(dir, 'runs.jsonl'), JSON.stringify(full) + '\n', 'utf8');
  return full;
}

export function readRuns(id) {
  const p = path.join(getProjectDir(id), 'runs.jsonl');
  if (!fs.existsSync(p)) return [];
  return fs.readFileSync(p, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

export function readFeedback(id) {
  const p = path.join(getProjectDir(id), 'feedback.jsonl');
  if (!fs.existsSync(p)) return [];
  return fs.readFileSync(p, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

export function appendFeedback(id, entry) {
  const dir = getProjectDir(id);
  fs.mkdirSync(dir, { recursive: true });
  const existing = readFeedback(id);
  const key = `${entry.cue ?? 'global'}::${entry.code || 'other'}`;
  const prior = existing.filter((e) => `${e.cue ?? 'global'}::${e.code || 'other'}` === key);
  const recurrence = prior.length + 1;
  const record = {
    id: entry.id || `fb-${String(existing.length + 1).padStart(4, '0')}`,
    key,
    cue: entry.cue ?? null,
    code: entry.code || 'other',
    severity: entry.severity || 'major',
    message: entry.message,
    status: entry.status || 'open',
    recurrence,
    source: entry.source || 'user',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  fs.appendFileSync(path.join(dir, 'feedback.jsonl'), JSON.stringify(record) + '\n', 'utf8');
  return record;
}

export function getLatestFeedbackByKey(id) {
  const all = readFeedback(id);
  const byKey = new Map();
  for (const item of all) {
    byKey.set(item.key || item.id, item);
  }
  return [...byKey.values()];
}

export function getOpenBlockingFeedback(id) {
  return getLatestFeedbackByKey(id).filter(
    (f) => ['open', 'planned', 'applied'].includes(f.status) && ['blocker', 'major'].includes(f.severity)
  );
}
