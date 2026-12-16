import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildEdlFromPlan } from '../src/edit/edl-builder.js';
import { validateEdl } from '../src/stages/verify.js';
import { buildClipVideoFilter, buildSrtAndTranscript, formatSrtTime } from '../src/stages/render.js';
import { buildChapters } from '../src/stages/deliver.js';

test('buildEdlFromPlan + validateEdl + filtergraph + SRT/chapters builders', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vlog-edl-test-'));
  fs.writeFileSync(path.join(tmpDir, 'img.jpg'), 'stub');
  fs.writeFileSync(path.join(tmpDir, 'vid.mp4'), 'stub');

  const mediaIndex = {
    media: [
      { id: 'm1', path: 'img.jpg', type: 'image', width: 1920, height: 1080, hasAudio: false, duration: null, gps: [20.98, 105.94] },
      { id: 'm2', path: 'vid.mp4', type: 'video', width: 1080, height: 1920, hasAudio: true, duration: 20, gps: [21.02, 105.78] },
    ],
    events: [
      {
        id: 'e01',
        title: 'Khởi đầu',
        segments: [{ id: 'e01s01', media: 'm1', in: 0, out: 4, focus: [0.5, 0.4] }],
      },
      {
        id: 'e02',
        title: 'Hành trình',
        segments: [{ id: 'e02s01', media: 'm2', in: 1, out: 12, focus: [0.5, 0.5] }],
      },
    ],
  };

  const shotsPlan = {
    cues: {
      '1': [{ segment: 'e01s01', role: 'photo', audio: 'mute' }],
      '2': [{ segment: 'e02s01', role: 'broll', audio: 'duck' }],
    },
  };

  const voiceTiming = {
    fps: 30,
    totalFrames: 300,
    cues: [
      {
        n: 1, section: 'Mở đầu', silent: false, text: 'Xin chào mọi người đến với vlog hôm nay.',
        startFrame: 0, frames: 120, speechFrames: 102, pauseFrames: 18,
        words: [{ text: 'Xin', startFrame: 0, endFrame: 15 }, { text: 'chào', startFrame: 16, endFrame: 30 }],
      },
      {
        n: 2, section: 'Hành trình', silent: false, text: 'Đây là hành trình thú vị tại VinUni.',
        startFrame: 120, frames: 180, speechFrames: 162, pauseFrames: 18,
        words: [{ text: 'Đây', startFrame: 120, endFrame: 140 }, { text: 'VinUni.', startFrame: 250, endFrame: 280 }],
      },
    ],
  };

  const edl = buildEdlFromPlan({ mediaIndex, shotsPlan, voiceTiming });
  const check = validateEdl({ edl, mediaIndex, voiceTiming, sourceRoot: tmpDir });
  assert.equal(check.ok, true, check.errors.join('\n'));

  // Portrait video inside 16:9 uses blurred background filter
  const portraitFilter = buildClipVideoFilter({ media: mediaIndex.media[1], clip: edl.clips[1], width: 1920, height: 1080, fps: 30 });
  assert.ok(portraitFilter.includes('boxblur'));

  // SRT & transcript
  assert.equal(formatSrtTime(65.125), '00:01:05,125');
  const { srt, transcript } = buildSrtAndTranscript(voiceTiming, edl.overlays);
  assert.ok(srt.includes('00:00:00,000 -->'));
  assert.ok(transcript.includes('00:00 -'));

  // Chapters
  const chapters = buildChapters({ ...voiceTiming, totalFrames: 1200 });
  assert.ok(chapters.length >= 3);
  assert.equal(chapters[0].startSec, 0);

  // Negative test: gap in EDL is caught
  edl.clips[1].start = 125;
  const bad = validateEdl({ edl, mediaIndex, voiceTiming, sourceRoot: tmpDir });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((e) => e.includes('hở hoặc chồng')));

  fs.rmSync(tmpDir, { recursive: true, force: true });
});
