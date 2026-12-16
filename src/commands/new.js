import fs from 'node:fs';
import path from 'node:path';
import { getProjectDir, resolveSourceRoot } from '../utils/paths.js';
import { createInitialState, writeProjectState } from '../utils/state.js';

export async function runNew(id, opts = {}) {
  if (!id || !/^[a-zA-Z0-9_-]+$/.test(id)) {
    throw new Error('Tên project <id> chỉ được gồm chữ, số, dấu gạch ngang (-) hoặc gạch dưới (_).');
  }
  const projectDir = getProjectDir(id);
  const statePath = path.join(projectDir, 'state.json');
  if (fs.existsSync(statePath) && !opts.force) {
    throw new Error(`Project "${id}" đã tồn tại tại ${projectDir}. Dùng --force nếu muốn tạo mới lại.`);
  }

  const sourceRoot = resolveSourceRoot(opts.source || '.');
  if (!fs.existsSync(sourceRoot)) {
    throw new Error(`Thư mục nguồn không tồn tại: ${sourceRoot}`);
  }

  const config = {
    source: opts.source || '.',
    sourceRoot,
    voice: opts.voice || '',
    target: opts.target || '6.5m',
    aspect: opts.aspect || '16:9',
    fps: 30,
    timezone: '+07:00',
    music: opts.music || 'none',
    title: opts.title || id,
  };

  for (const sub of ['qa/ingest', 'qa/plan', 'qa/auto', 'qa/final', 'voice/parts', 'render', 'deliver']) {
    fs.mkdirSync(path.join(projectDir, sub), { recursive: true });
  }

  const state = createInitialState(id, config);
  writeProjectState(id, state);
  console.log(`Đã tạo project "${id}" tại ${projectDir}`);
  console.log(`Tiếp theo: npm run vlog -- run ${id} --until index`);
  return state;
}
