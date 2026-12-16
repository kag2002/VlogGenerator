import fs from 'node:fs';
import path from 'node:path';
import { getProjectDir } from '../utils/paths.js';
import { appendRun, markStageDone, readProjectState } from '../utils/state.js';
import { buildMediaIndexFromMarkdown } from '../indexers/markdown-adapter.js';
import { buildAutoMediaIndex } from '../indexers/auto-index.js';

export function detectExistingIndex(sourceRoot) {
  const candidates = ['MEDIA_INDEX.md', 'media-index.json', 'events.json', 'index.csv'];
  for (const name of candidates) {
    const p = path.join(sourceRoot, name);
    if (fs.existsSync(p)) {
      return { kind: path.extname(name).slice(1).toLowerCase(), path: p, name };
    }
  }
  return null;
}

export async function runIndexStage(id, opts = {}) {
  const startedAt = new Date().toISOString();
  const state = readProjectState(id);
  const projectDir = getProjectDir(id);
  const ingestPath = path.join(projectDir, 'ingest.json');
  if (!fs.existsSync(ingestPath)) {
    throw new Error(`Chưa có ingest.json. Chạy "npm run vlog -- run ${id} --stage ingest" trước.`);
  }
  const ingestData = JSON.parse(fs.readFileSync(ingestPath, 'utf8'));

  const existing = opts.auto ? null : detectExistingIndex(state.config.sourceRoot);
  let mediaIndex;

  if (existing && existing.name === 'MEDIA_INDEX.md') {
    console.log(`[index] Phát hiện index sẵn có: ${existing.name} -> chạy markdown-adapter.`);
    mediaIndex = buildMediaIndexFromMarkdown(existing.path, ingestData);
  } else if (existing && existing.kind === 'json') {
    console.log(`[index] Phát hiện index JSON sẵn có: ${existing.name}.`);
    mediaIndex = JSON.parse(fs.readFileSync(existing.path, 'utf8'));
  } else {
    console.log('[index] Không có index sẵn có -> chạy auto-index theo thời gian/GPS + cắt cảnh.');
    mediaIndex = await buildAutoMediaIndex(ingestData, {
      skipPythonSignals: Boolean(opts['skip-python']),
    });
  }

  const outPath = path.join(projectDir, 'media-index.json');
  fs.writeFileSync(outPath, JSON.stringify(mediaIndex, null, 2) + '\n', 'utf8');
  markStageDone(id, 'index');

  const segCount = mediaIndex.events.reduce((acc, e) => acc + e.segments.length, 0);
  appendRun(id, {
    stage: 'index',
    actor: 'runner',
    startedAt,
    finishedAt: new Date().toISOString(),
    status: 'ok',
    checks: {
      adapter: mediaIndex.sourceAdapter || 'unknown',
      media: mediaIndex.media.length,
      events: mediaIndex.events.length,
      segments: segCount,
    },
    artifacts: ['media-index.json'],
    notes: `${mediaIndex.events.length} sự kiện, ${segCount} segment`,
  });

  console.log(`[index] Hoàn tất: ${mediaIndex.events.length} sự kiện, ${segCount} segment -> ${outPath}`);
  return mediaIndex;
}
