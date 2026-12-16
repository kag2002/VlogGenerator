import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { getFfmpegPath, getProjectDir } from '../src/utils/paths.js';
import { runNew } from '../src/commands/new.js';
import { runApprove } from '../src/commands/status.js';
import { runIngest } from '../src/stages/ingest.js';
import { runIndexStage } from '../src/stages/index-media.js';
import { runScriptStage } from '../src/stages/script.js';
import { runVoiceStage } from '../src/stages/voice.js';
import { runEditStage } from '../src/stages/edit.js';
import { runRenderStage } from '../src/stages/render.js';
import { runDeliverStage } from '../src/stages/deliver.js';

function makeWav(sec, freq = 330, sr = 24000) {
  return execFileSync(getFfmpegPath(), [
    '-f', 'lavfi', '-i', `sine=frequency=${freq}:sample_rate=${sr}:duration=${sec}`,
    '-af', 'volume=0.22',
    '-f', 'wav', '-c:a', 'pcm_s16le', 'pipe:1',
  ], { stdio: ['ignore', 'pipe', 'ignore'] });
}

test('E2E 30s synthetic fixture: ingest -> auto-index -> script -> mock CIT voice -> edit/verify -> render (16:9 + 9:16) -> deliver', async () => {
  const ffmpeg = getFfmpegPath();
  const fixtureId = `fixture-e2e-${Date.now()}`;
  const fixtureSource = fs.mkdtempSync(path.join(os.tmpdir(), 'vlog-fixture-src-'));
  const projectDir = getProjectDir(fixtureId);

  // 1. Generate synthetic media via ffmpeg (landscape video, portrait video, color photo)
  execFileSync(ffmpeg, [
    '-y',
    '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30:duration=12',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=12',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '128k',
    path.join(fixtureSource, 'clip_land.mp4'),
  ], { stdio: 'ignore' });

  execFileSync(ffmpeg, [
    '-y',
    '-f', 'lavfi', '-i', 'testsrc2=size=720x1280:rate=30:duration=12',
    '-f', 'lavfi', '-i', 'sine=frequency=520:sample_rate=48000:duration=12',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '128k',
    path.join(fixtureSource, 'clip_port.mp4'),
  ], { stdio: 'ignore' });

  execFileSync(ffmpeg, [
    '-y',
    '-f', 'lavfi', '-i', 'color=c=0x1e3a8a:size=1920x1080:duration=1',
    '-frames:v', '1',
    path.join(fixtureSource, 'photo_still.png'),
  ], { stdio: 'ignore' });

  // 2. Start local mock CIT Voice Studio server (~5.4s per spoken cue so 5 spoken + 1 nat = ~31s total)
  const wav54 = makeWav(5.0, 380, 24000);
  const server = http.createServer((req, res) => {
    if (req.url === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok', engine: 'mock-cit-e2e', sample_rate: 24000, languages: ['vi'], supports_emotions: true }));
      return;
    }
    if (req.url === '/voices') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify([{ voice_id: 'Trúc Ly' }]));
      return;
    }
    if (req.url === '/api/tts/generate') {
      req.resume();
      req.on('end', () => {
        res.writeHead(200, {
          'Content-Type': 'audio/wav',
          'X-Duration-Seconds': '5.0',
          'X-Sample-Rate': '24000',
          'X-AI-Generated': 'true',
        });
        res.end(wav54);
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // Stage 0 & 1: new + ingest + auto-index
    await runNew(fixtureId, { source: fixtureSource, voice: 'Trúc Ly', target: '30s', aspect: 'both', title: 'Fixture E2E Vlog' });
    const ing = await runIngest(fixtureId, { concurrency: 2 });
    assert.equal(ing.okCount, 3);

    const idx = await runIndexStage(fixtureId, { auto: true, 'skip-python': true });
    assert.equal(idx.media.length, 3);
    assert.ok(idx.events.length >= 1);
    runApprove(fixtureId, 'events');

    // Stage 2: write cues + shots.plan + script.md + pronounce.json -> plan-check
    const segs = idx.events.flatMap((e) => e.segments);
    const landSeg = segs.find((s) => idx.media.find((m) => m.id === s.media).path === 'clip_land.mp4');
    const portSeg = segs.find((s) => idx.media.find((m) => m.id === s.media).path === 'clip_port.mp4');
    const imgSeg = segs.find((s) => idx.media.find((m) => m.id === s.media).path === 'photo_still.png');

    fs.writeFileSync(path.join(projectDir, 'script.md'), '# Fixture E2E\n\n## Tiêu chí QA\n- Đạt chuẩn kỹ thuật.\n', 'utf8');
    fs.writeFileSync(path.join(projectDir, 'pronounce.json'), JSON.stringify({ AI: 'ây ai' }, null, 2), 'utf8');
    fs.writeFileSync(path.join(projectDir, 'cues.json'), JSON.stringify([
      { n: 1, section: 'Mở đầu', seconds: 4.0, pauseAfter: 0.5, text: 'Xin chào mọi người đến với bài kiểm thử hệ thống Vlog Studio.' },
      { n: 2, section: 'Mở đầu', seconds: 5.0, pauseAfter: 0.5, text: 'Đây là cảnh quay dọc được tự động thêm nền mờ chuyên nghiệp.' },
      { n: 3, section: 'Diễn biến', silent: true, audio: 'nat', seconds: 3.0, text: '' },
      { n: 4, section: 'Diễn biến', seconds: 5.0, pauseAfter: 0.5, text: 'Mọi câu thoại được căn biên khung hình ba mươi khung hình mỗi giây.' },
      { n: 5, section: 'Kết thúc', seconds: 5.0, pauseAfter: 0.5, text: 'Âm thanh được chuẩn hóa đúng mức âm lượng cho YouTube.' },
      { n: 6, section: 'Kết thúc', seconds: 5.0, pauseAfter: 0.5, text: 'Cảm ơn mọi người đã theo dõi và hẹn gặp lại!' },
    ], null, 2), 'utf8');
    fs.writeFileSync(path.join(projectDir, 'shots.plan.json'), JSON.stringify({
      cues: {
        '1': [
          { segment: imgSeg.id, role: 'photo', audio: 'mute' },
          { segment: landSeg.id, role: 'broll', audio: 'duck' },
        ],
        '2': [{ segment: portSeg.id, role: 'broll', audio: 'duck' }],
        '3': [{ segment: landSeg.id, role: 'aroll', audio: 'nat', repeatReason: 'fixture-nat' }],
        '4': [{ segment: landSeg.id, role: 'broll', audio: 'duck', repeatReason: 'fixture-reuse' }],
        '5': [{ segment: portSeg.id, role: 'broll', audio: 'duck', repeatReason: 'fixture-reuse' }],
        '6': [{ segment: landSeg.id, role: 'broll', audio: 'mute', repeatReason: 'fixture-outro' }],
      },
    }, null, 2), 'utf8');

    const scriptRes = await runScriptStage(fixtureId, { baseUrl });
    assert.equal(scriptRes.ok, true);
    runApprove(fixtureId, 'script');

    // Stage 3: Voice via mock CIT (skip whisper because audio is pure sine wave)
    const timing = await runVoiceStage(fixtureId, { baseUrl, 'skip-whisper': true });
    assert.ok(timing.totalSeconds >= 30, `Expected >= 30s fixture, got ${timing.totalSeconds}s`);

    // Stage 4: Edit + Verify + QA frames + QA packet
    const editRes = await runEditStage(fixtureId, {});
    assert.equal(editRes.ok, true);
    assert.ok(fs.existsSync(path.join(projectDir, 'qa', 'auto', 'index.html')));
    assert.ok(fs.existsSync(editRes.packetPath));
    runApprove(fixtureId, 'edit');

    // Stage 5: Render both 16:9 and 9:16 + automated media checks (-14 LUFS, <=1 frame drift, 0 black)
    const renderRes = await runRenderStage(fixtureId, { aspect: 'both', loudness: -14 });
    assert.equal(renderRes.ok, true);
    assert.equal(renderRes.outputs.length, 2);
    for (const o of renderRes.outputs) {
      assert.equal(o.check.ok, true, o.check.errors.join('\n'));
      assert.ok(o.check.driftFrames <= 1.0, `drift ${o.check.driftFrames} > 1 frame`);
      assert.ok(Math.abs(o.check.measuredLufs - (-14)) <= 1.2, `LUFS=${o.check.measuredLufs}`);
      assert.equal(o.check.finalFrames.length, 6);
    }

    // Stage 6: Deliver + final gate
    const delivRes = await runDeliverStage(fixtureId);
    assert.equal(delivRes.ok, true);
    assert.ok(fs.readFileSync(path.join(projectDir, 'deliver', 'DESCRIPTION.md'), 'utf8').includes('Giọng đọc được tạo bằng AI'));
    assert.ok(fs.existsSync(path.join(projectDir, 'PROMPTS.md')));
    assert.ok(fs.existsSync(path.join(projectDir, 'runs.jsonl')));
  } finally {
    server.close();
    fs.rmSync(fixtureSource, { recursive: true, force: true });
    fs.rmSync(projectDir, { recursive: true, force: true });
  }
});
