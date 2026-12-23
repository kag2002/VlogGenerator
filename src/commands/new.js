import fs from 'node:fs';
import path from 'node:path';
import { getProjectDir, resolveSourceRoot } from '../utils/paths.js';
import { createInitialState, writeProjectState } from '../utils/state.js';
import { DEFAULT_STYLE_ID, getStylePreset } from '../styles/presets.js';

export function writeProjectBrief(projectDir, { title, idea, styleId, challenge = null, target = '', aspect = '' }) {
  const preset = getStylePreset(styleId);
  let ch = challenge;
  if (!ch) {
    const chPath = path.join(projectDir, 'challenge.json');
    if (fs.existsSync(chPath)) {
      try {
        ch = JSON.parse(fs.readFileSync(chPath, 'utf8'));
      } catch {
        ch = null;
      }
    }
  }

  const lines = [
    `# Brief dự án: ${title}`,
    '',
    `- **Phong cách (Style):** ${preset.name} (\`${preset.id}\`)`,
    `- **Giọng điệu kịch bản:** ${preset.scriptGuidance.tone}`,
    `- **Nhịp dựng & lời thoại:** ${preset.scriptGuidance.pacing}`,
    `- **Mở đầu (Hook):** ${preset.scriptGuidance.hook}`,
    `- **Prosody mặc định:** \`${preset.scriptGuidance.prosodyDefault}\``,
    `- **Nhạc nền:** \`${preset.bgm.mood}\``,
  ];
  if (target) lines.push(`- **Thời lượng mục tiêu:** \`${target}\``);
  if (aspect) lines.push(`- **Khung hình:** \`${aspect}\``);

  lines.push(
    '',
    '## Ý tưởng & yêu cầu của người dùng',
    '',
    idea && idea.trim() ? idea.trim() : '(Chưa nhập ý tưởng cụ thể. Tự phân tích và kể câu chuyện chân thực từ media đã index.)',
    ''
  );

  const parsed = ch?.parsed;
  if (parsed && (parsed.title || parsed.deadline || parsed.format || parsed.objectives?.length || parsed.angles?.length || parsed.requiredHashtags?.length || parsed.mandatoryComment)) {
    lines.push('## Đề bài Challenge BTC', '');
    if (parsed.title) lines.push(`- **Tên Challenge:** ${parsed.title}`);
    if (parsed.deadline) lines.push(`- **Deadline:** ${parsed.deadline}`);
    if (parsed.format) lines.push(`- **Hình thức:** ${parsed.format}`);
    if (parsed.requiredHashtags?.length) lines.push(`- **Hashtag bắt buộc:** ${parsed.requiredHashtags.join(' ')}`);
    if (parsed.mandatoryComment) lines.push(`- **Comment CTA bắt buộc:** ${parsed.mandatoryComment}`);
    if (parsed.objectives?.length) {
      lines.push('', '### Mục tiêu BTC');
      for (const obj of parsed.objectives) lines.push(`- ${obj}`);
    }
    if (parsed.angles?.length) {
      lines.push('', '### Gợi ý góc kể');
      for (const ang of parsed.angles) lines.push(`- ${ang}`);
    }
    if (parsed.sideReminders?.length) {
      lines.push('', '### Lưu ý khác');
      for (const rem of parsed.sideReminders) lines.push(`- ${rem.text}`);
    }
    lines.push('');
  }

  fs.writeFileSync(path.join(projectDir, 'brief.md'), lines.join('\n'), 'utf8');
}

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

  const preset = getStylePreset(opts.style || DEFAULT_STYLE_ID);
  const config = {
    source: opts.source || '.',
    sourceRoot,
    voice: opts.voice || '',
    target: opts.target || '6.5m',
    aspect: opts.aspect || '16:9',
    fps: 30,
    timezone: '+07:00',
    music: opts.music || 'auto',
    title: opts.title || id,
    style: preset.id,
    idea: opts.idea || '',
  };

  for (const sub of ['qa/ingest', 'qa/plan', 'qa/auto', 'qa/final', 'voice/parts', 'render', 'deliver']) {
    fs.mkdirSync(path.join(projectDir, sub), { recursive: true });
  }

  writeProjectBrief(projectDir, {
    title: config.title,
    idea: config.idea,
    styleId: config.style,
    target: config.target,
    aspect: config.aspect,
  });
  const state = createInitialState(id, config);
  writeProjectState(id, state);
  console.log(`Đã tạo project "${id}" (style=${preset.id}) tại ${projectDir}`);
  console.log(`Tiếp theo: npm run vlog -- run ${id} --until index`);
  return state;
}
