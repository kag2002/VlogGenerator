import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_SOURCE_ROOT, SOURCE_MANIFEST_PATH, getProjectDir } from '../utils/paths.js';
import { verifySourceManifest } from '../utils/manifest.js';
import { appendRun, getLatestFeedbackByKey, markStageDone, readProjectState, readRuns } from '../utils/state.js';
import { buildSrtAndTranscript, formatMmSs } from './render.js';

export function buildChapters(voiceTiming) {
  const fps = voiceTiming.fps || 30;
  const totalSec = voiceTiming.totalFrames / fps;
  const raw = [];
  let lastSection = null;

  for (const cue of voiceTiming.cues) {
    const secName = (cue.section || 'Nội dung').trim();
    const startSec = Math.floor(cue.startFrame / fps);
    if (raw.length === 0) {
      raw.push({ startSec: 0, title: secName });
      lastSection = secName;
    } else if (secName !== lastSection && startSec - raw[raw.length - 1].startSec >= 10) {
      raw.push({ startSec, title: secName });
      lastSection = secName;
    }
  }

  // Ensure >= 3 chapters when video >= 30s
  if (raw.length < 3 && totalSec >= 30) {
    return [
      { startSec: 0, title: raw[0]?.title || 'Mở đầu' },
      { startSec: Math.floor(totalSec / 3), title: 'Diễn biến chính' },
      { startSec: Math.floor((totalSec * 2) / 3), title: 'Cao trào và kết' },
    ];
  }
  return raw;
}

export function validateDeliverables(projectDir, id) {
  const errors = [];
  const required = [
    `render/${id}.mp4`,
    `render/${id}.srt`,
    'deliver/transcript.txt',
    'deliver/chapters.txt',
    'deliver/DESCRIPTION.md',
    'PROMPTS.md',
  ];
  for (const rel of required) {
    const p = path.join(projectDir, rel);
    if (!fs.existsSync(p) || fs.statSync(p).size === 0) {
      errors.push(`Thiếu hoặc rỗng thành phẩm: ${rel}`);
    }
  }

  const descPath = path.join(projectDir, 'deliver', 'DESCRIPTION.md');
  if (fs.existsSync(descPath)) {
    const desc = fs.readFileSync(descPath, 'utf8');
    if (!desc.includes('Giọng đọc được tạo bằng AI')) {
      errors.push('DESCRIPTION.md thiếu dòng bắt buộc "Giọng đọc được tạo bằng AI".');
    }
  }

  const chapPath = path.join(projectDir, 'deliver', 'chapters.txt');
  if (fs.existsSync(chapPath)) {
    const lines = fs.readFileSync(chapPath, 'utf8').split('\n').filter(Boolean);
    if (!lines[0]?.startsWith('00:00:')) {
      errors.push('chapters.txt phải bắt đầu bằng 00:00.');
    }
  }

  return { ok: errors.length === 0, errors };
}

export async function runDeliverStage(id) {
  const startedAt = new Date().toISOString();
  const state = readProjectState(id);
  const projectDir = getProjectDir(id);
  const deliverDir = path.join(projectDir, 'deliver');
  fs.mkdirSync(deliverDir, { recursive: true });

  const voiceTiming = JSON.parse(fs.readFileSync(path.join(projectDir, 'voice', 'voice.timing.json'), 'utf8'));
  const voiceManifestPath = path.join(projectDir, 'voice', 'manifest.json');
  const voiceManifest = fs.existsSync(voiceManifestPath)
    ? JSON.parse(fs.readFileSync(voiceManifestPath, 'utf8'))
    : { engine: voiceTiming.engine || 'unknown', voiceId: voiceTiming.voiceId || 'unknown' };
  const edl = JSON.parse(fs.readFileSync(path.join(projectDir, 'edl.json'), 'utf8'));
  const mediaIndex = JSON.parse(fs.readFileSync(path.join(projectDir, 'media-index.json'), 'utf8'));

  // 1. Transcript (ensure fresh)
  const { transcript } = buildSrtAndTranscript(voiceTiming, edl.overlays);
  fs.writeFileSync(path.join(deliverDir, 'transcript.txt'), transcript, 'utf8');

  // 2. Chapters
  const chapters = buildChapters(voiceTiming);
  const chaptersText = chapters.map((c) => `${formatMmSs(c.startSec)}: ${c.title}`).join('\n') + '\n';
  fs.writeFileSync(path.join(deliverDir, 'chapters.txt'), chaptersText, 'utf8');

  // 3. DESCRIPTION.md
  const title = state.config.title || id;
  const aiLine = `Giọng đọc được tạo bằng AI (CIT Voice Studio · ${voiceManifest.engine} · ${voiceManifest.voiceId}).`;
  const descriptionMd = `# ${title}

Vlog được dựng tự động từ ${mediaIndex.media.length} tư liệu gốc (${mediaIndex.events.length} chặng sự kiện) bằng hệ thống Vlog Studio.

## Nội dung chính (Chương)
${chapters.map((c) => `- ${formatMmSs(c.startSec)} ${c.title}`).join('\n')}

## Minh bạch nội dung
${aiLine}
`;
  fs.writeFileSync(path.join(deliverDir, 'DESCRIPTION.md'), descriptionMd, 'utf8');

  // 3b. PUBLISH.json (Titles, Thumbnail texts, Social description, Hashtags)
  const publishPath = path.join(deliverDir, 'PUBLISH.json');
  const publishData = {
    titles: [
      `${title} Từ dev ngồi gõ code đến Lab Coach và cúp NASA Space Apps Challenge`,
      `Đi học AI cho vui, ai ngờ mở khóa cả một thế giới | ${title}`,
      `Từ đi lính hành quân tới AI Thực chiến tại VinUni: Một năm thay đổi hoàn toàn`,
      `Học hết sức, chơi hết mình ở AI Thực chiến có gì vui? (Vlog hành trình thật)`,
    ],
    thumbnailTexts: [
      'TÔI LÀ AI SAU AI THỰC CHIẾN?',
      'ĐI HỌC AI... ẴM LUÔN CÚP NASA!',
      'TỪ DEV -> ĐI LÍNH -> AI THỰC CHIẾN',
      'HỌC AI MÀ VUI THẾ NÀY Á?',
    ],
    description: [
      `Nếu ai hỏi mình là ai sau AI Thực chiến, chắc không trả lời gọn trong một chức danh được.`,
      `Từ một lập trình viên quen ngồi nhìn màn hình, rẽ ngang đi lính học sĩ quan dự bị, rồi liều mình ứng tuyển AI Thực chiến tại VinUni: đi thi, tự chở đồ lên trọ, làm Lab Coach đi tuần bắt học viên ngủ gục, thức xuyên đêm Hackathon, host sân khấu một nghìn học viên, lần đầu được tri ân 20/11 và mang về chiếc cúp NASA Space Apps Challenge.`,
      `Nếu bạn đang là sinh viên, dev hay người trẻ muốn bước ra khỏi vùng an toàn để học AI theo kiểu thực chiến thật sự, hy vọng chiếc vlog nhỏ này sẽ tiếp thêm động lực cho bạn!`,
      '',
      'Các mốc chính:',
      ...chapters.map((c) => `${formatMmSs(c.startSec)} ${c.title}`),
      '',
      aiLine,
    ].join('\n'),
    hashtags: [
      '#AIThucChien',
      '#AIinAction',
      '#VinUni',
      '#HocAI',
      '#TriTueNhanTao',
      '#LapTrinhVien',
      '#DevVietnam',
      '#SinhVienIT',
      '#TechVlog',
      '#Hackathon',
      '#NASASpaceAppsChallenge',
      '#LabCoach',
      '#BuocRaKhoiVungAnToan',
      '#VlogHanhTrinh',
    ],
  };
  fs.writeFileSync(publishPath, JSON.stringify(publishData, null, 2) + '\n', 'utf8');

  // 4. PROMPTS.md (Production log)
  const runs = readRuns(id);
  const feedback = getLatestFeedbackByKey(id);
  const promptsMd = `# Nhật ký dựng Vlog: ${title} (\`${id}\`)

## 1. Nguồn & Index
- Thư mục nguồn: \`${state.config.sourceRoot}\`
- Adapter index: \`${mediaIndex.sourceAdapter || 'unknown'}\` (${mediaIndex.media.length} media, ${mediaIndex.events.length} sự kiện)
- Engine dựng hình: Hybrid \`ffmpeg\` + Playwright Chrome (30 fps CFR, H.264 + AAC, chuẩn hóa -14 LUFS)

## 2. Giọng đọc (Minh bạch AI)
- ${aiLine}
- Tham số: speed=${voiceManifest.speed ?? 1.0}, temperature=${voiceManifest.temperature ?? 0.7}, seed=${voiceManifest.seed ?? 42}, sample_rate=${voiceManifest.sampleRate ?? voiceTiming.sampleRate}

## 3. Lịch sử chạy (\`runs.jsonl\`)
| Thời điểm | Stage | Actor | Trạng thái | Ghi chú |
|---|---|---|---|---|
${runs.map((r) => `| ${r.startedAt} | ${r.stage} | ${r.actor} | ${r.status} | ${r.notes || JSON.stringify(r.checks)} |`).join('\n')}

## 4. Feedback & QA (\`feedback.jsonl\`)
${feedback.length === 0 ? '- Không có finding mở.' : feedback.map((f) => `- [${f.status}/${f.severity}] cue=${f.cue ?? '-'} \`${f.code}\` (x${f.recurrence}): ${f.message}`).join('\n')}
`;
  fs.writeFileSync(path.join(projectDir, 'PROMPTS.md'), promptsMd, 'utf8');

  // Gate cuối: check deliverables + source SHA-1
  const delivCheck = validateDeliverables(projectDir, id);
  let manifestCheck = { ok: true, checked: 0, mismatches: [] };
  if (path.resolve(state.config.sourceRoot) === path.resolve(DEFAULT_SOURCE_ROOT) && fs.existsSync(SOURCE_MANIFEST_PATH)) {
    manifestCheck = await verifySourceManifest(state.config.sourceRoot, SOURCE_MANIFEST_PATH);
  }

  const ok = delivCheck.ok && manifestCheck.ok;
  if (ok) markStageDone(id, 'deliver');

  appendRun(id, {
    stage: 'deliver',
    actor: 'runner',
    startedAt,
    finishedAt: new Date().toISOString(),
    status: ok ? 'ok' : 'error',
    checks: { deliverablesOk: delivCheck.ok, manifestOk: manifestCheck.ok, chapters: chapters.length },
    artifacts: ['deliver/transcript.txt', 'deliver/chapters.txt', 'deliver/DESCRIPTION.md', 'PROMPTS.md'],
  });

  if (!ok) {
    throw new Error(`Gate bàn giao thất bại: ${[...delivCheck.errors, ...manifestCheck.mismatches.map((m) => m.path)].join('; ')}`);
  }

  console.log(`[deliver] Hoàn tất bàn giao & Gate cuối XANH (${chapters.length} chương).`);
  return { ok: true, chapters };
}
