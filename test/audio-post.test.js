import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { getFfmpegPath } from '../src/utils/paths.js';
import {
  applyAudioEffects,
  fitAudioToSlot,
  listVoiceEffectPresets,
  separateAudioStems,
} from '../src/voice/audio-post.js';

function makeTmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'vlog-audio-post-'));
}

test('listVoiceEffectPresets exposes built-in vlog presets', async () => {
  const presets = await listVoiceEffectPresets();
  for (const name of ['vlog_clean', 'warm_story', 'radio', 'echo_chamber', 'deep_voice', 'robotic']) {
    assert.ok(presets[name], `Missing preset ${name}`);
    assert.ok(Array.isArray(presets[name].effects_chain));
  }
});

test('applyAudioEffects applies vlog_clean and radio presets on real WAV', async () => {
  const dir = makeTmpDir();
  try {
    const src = path.join(dir, 'src.wav');
    const outClean = path.join(dir, 'clean.wav');
    const outRadio = path.join(dir, 'radio.wav');
    execFileSync(getFfmpegPath(), [
      '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.0',
      '-ar', '24000', '-ac', '1', '-c:a', 'pcm_s16le', src,
    ]);

    const r1 = await applyAudioEffects(src, outClean, { preset: 'vlog_clean' });
    assert.equal(r1.ok, true);
    assert.equal(r1.effects, 3);
    assert.ok(fs.statSync(outClean).size > 1000);

    const r2 = await applyAudioEffects(src, outRadio, { preset: 'radio' });
    assert.equal(r2.ok, true);
    assert.equal(r2.effects, 4);
    assert.ok(fs.statSync(outRadio).size > 1000);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('fitAudioToSlot trims long inner pause and time-fits into shorter slot', async () => {
  const dir = makeTmpDir();
  try {
    const src = path.join(dir, 'paused.wav');
    const outTidied = path.join(dir, 'tidied.wav');
    const outFitted = path.join(dir, 'fitted.wav');
    // 0.4s silence + 0.8s tone + 1.0s inner pause + 0.8s tone + 0.4s silence = 3.4s total
    execFileSync(getFfmpegPath(), [
      '-y',
      '-f', 'lavfi', '-i', 'anullsrc=r=24000:cl=mono:d=0.4',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.8:sample_rate=24000',
      '-f', 'lavfi', '-i', 'anullsrc=r=24000:cl=mono:d=1.0',
      '-f', 'lavfi', '-i', 'sine=frequency=520:duration=0.8:sample_rate=24000',
      '-f', 'lavfi', '-i', 'anullsrc=r=24000:cl=mono:d=0.4',
      '-filter_complex', '[0][1][2][3][4]concat=n=5:v=0:a=1',
      '-c:a', 'pcm_s16le', src,
    ]);

    const rTidy = await fitAudioToSlot(src, outTidied, { slotSec: 0, maxPause: 0.3 });
    assert.equal(rTidy.ok, true);
    assert.equal(rTidy.status, 'tidy');
    assert.ok(rTidy.rawSec > 3.3, `expected rawSec > 3.3, got ${rTidy.rawSec}`);
    assert.ok(rTidy.finalSec < 2.2, `expected pause-trimmed finalSec < 2.2, got ${rTidy.finalSec}`);

    const rFit = await fitAudioToSlot(src, outFitted, { slotSec: 1.6, maxPause: 0.3 });
    assert.equal(rFit.ok, true);
    assert.equal(rFit.status, 'tight');
    assert.ok(rFit.factor > 1.15 && rFit.factor <= 1.35, `unexpected factor ${rFit.factor}`);
    assert.ok(Math.abs(rFit.finalSec - 1.6) < 0.12, `expected ~1.6s, got ${rFit.finalSec}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('separateAudioStems fails cleanly when model file is missing', async () => {
  await assert.rejects(
    () => separateAudioStems('/tmp/in.wav', {
      modelPath: '/tmp/nonexistent-uvr-model.onnx',
      vocalsPath: '/tmp/v.wav',
      backgroundPath: '/tmp/b.wav',
    }),
    /Model file not found/i
  );
});
