import fs from 'node:fs';
import path from 'node:path';
import {
  VENV_PYTHON,
  VLOG_DIR,
  getCitBaseUrl,
  getFfmpegPath,
  getFfprobePath,
  getProjectDir,
} from '../utils/paths.js';
import { sha256Text } from '../utils/manifest.js';
import { runCmd } from '../utils/exec.js';
import { appendRun, markStageDone, readProjectState } from '../utils/state.js';
import {
  applyPronunciation,
  citGenerate,
  citHealth,
  citVoices,
  extractVoiceIds,
  stripVoiceTags,
  validateVoiceTags,
} from '../voice/cit-client.js';
import { alignWordsToScript } from '../voice/align.js';
import { applyAudioEffects, fitAudioToSlot } from '../voice/audio-post.js';
import { PROSODY_PRESETS } from '../styles/presets.js';

export { PROSODY_PRESETS };

async function probeAudioDuration(wavPath) {
  const { stdout } = await runCmd(getFfprobePath(), [
    '-v', 'quiet',
    '-print_format', 'json',
    '-show_format',
    '-show_streams',
    wavPath,
  ]);
  const data = JSON.parse(stdout);
  const aStream = (data.streams || []).find((s) => s.codec_type === 'audio');
  return {
    duration: parseFloat(aStream?.duration || data.format?.duration || 0),
    sampleRate: parseInt(aStream?.sample_rate || 48000, 10),
  };
}

async function runWhisperBatchAlign(wavPaths, { model = 'small', language = 'vi' } = {}) {
  if (!wavPaths.length) return {};
  const script = path.join(VLOG_DIR, 'src', 'python', 'whisper_align.py');
  const { stdout } = await runCmd(
    VENV_PYTHON,
    [script, '--model', model, '--language', language, '--batch'],
    { input: JSON.stringify(wavPaths) }
  );
  return JSON.parse(stdout);
}

async function generateSilenceWav(outPath, durationSec, sampleRate) {
  await runCmd(getFfmpegPath(), [
    '-y',
    '-f', 'lavfi',
    '-i', `anullsrc=channel_layout=mono:sample_rate=${sampleRate}`,
    '-t', durationSec.toFixed(6),
    '-c:a', 'pcm_s16le',
    outPath,
  ]);
}

async function padAudioToExactDuration(inPath, outPath, targetSec, sampleRate) {
  await runCmd(getFfmpegPath(), [
    '-y',
    '-i', inPath,
    '-af', `aresample=${sampleRate},aformat=channel_layouts=mono,apad=whole_dur=${targetSec.toFixed(6)}`,
    '-t', targetSec.toFixed(6),
    '-c:a', 'pcm_s16le',
    outPath,
  ]);
}

export async function runVoiceCheck(id, opts = {}) {
  const state = readProjectState(id);
  const projectDir = getProjectDir(id);
  const baseUrl = opts.baseUrl || getCitBaseUrl();
  const cuesPath = path.join(projectDir, 'cues.json');
  const pronouncePath = path.join(projectDir, 'pronounce.json');

  const cues = fs.existsSync(cuesPath) ? JSON.parse(fs.readFileSync(cuesPath, 'utf8')) : [];
  const pronounce = fs.existsSync(pronouncePath) ? JSON.parse(fs.readFileSync(pronouncePath, 'utf8')) : {};
  const voiceId = opts.voice || state.config.voice || '';

  const errors = [];
  const warnings = [];
  let health = null;
  let voices = [];

  try {
    health = await citHealth(baseUrl);
    if (!health.ok) errors.push(`CIT /health không ok (status=${health.status}).`);
    if (!health.supportsVi) errors.push(`Model CIT hiện tại không hỗ trợ tiếng Việt (languages=${JSON.stringify(health.languages)}).`);
  } catch (err) {
    errors.push(`Không kết nối được CIT Voice Studio tại ${baseUrl}: ${err.message}`);
  }

  if (health?.ok) {
    try {
      voices = extractVoiceIds(await citVoices(baseUrl));
      if (!voiceId) {
        warnings.push(`Chưa cấu hình voice_id. Các giọng sẵn có: ${voices.join(', ')}`);
      } else if (voices.length > 0 && !voices.includes(voiceId)) {
        errors.push(`voice_id "${voiceId}" không có trong /voices (${voices.join(', ')}).`);
      }
    } catch (err) {
      errors.push(`Lỗi đọc /voices: ${err.message}`);
    }
  }

  let totalChars = 0;
  let estSec = 0;
  for (const cue of cues) {
    if (cue.silent) {
      estSec += Number(cue.seconds || 0);
      continue;
    }
    const pronounced = applyPronunciation(cue.text, pronounce);
    totalChars += stripVoiceTags(pronounced).length;
    estSec += Number(cue.seconds || 0) + Number(cue.pauseAfter ?? 0.6);
    const tagErrs = validateVoiceTags(cue.text, { supportsEmotions: Boolean(health?.supportsEmotions) });
    for (const te of tagErrs) errors.push(`Cue ${cue.n}: ${te}`);
  }

  const summary = {
    ok: errors.length === 0,
    baseUrl,
    health,
    voices,
    voiceId,
    cueCount: cues.length,
    spokenCues: cues.filter((c) => !c.silent).length,
    totalChars,
    estimatedSeconds: Number(estSec.toFixed(1)),
    errors,
    warnings,
  };

  console.log('=== Voice Gate (--check) ===');
  console.log(`CIT: ${health ? `${health.status} | engine=${health.engine} | sr=${health.sampleRate} | emotions=${health.supportsEmotions}` : 'KHÔNG KẾT NỐI'}`);
  console.log(`Giọng: ${voiceId || '(chưa chọn)'} | Tổng số cue: ${cues.length} (${summary.spokenCues} câu đọc) | ${totalChars} ký tự | ~${summary.estimatedSeconds}s`);
  for (const w of warnings) console.log(`[WARN] ${w}`);
  for (const e of errors) console.log(`[FAIL] ${e}`);
  return summary;
}

// Canonical PROSODY_PRESETS is imported from ../styles/presets.js

export async function runVoiceStage(id, opts = {}) {
  if (opts.check) {
    return await runVoiceCheck(id, opts);
  }

  const startedAt = new Date().toISOString();
  const state = readProjectState(id);
  const projectDir = getProjectDir(id);
  const baseUrl = opts.baseUrl || getCitBaseUrl();
  const fps = state.config.fps || 30;
  const speed = Number(opts.speed || 1.0);
  const temperature = Number(opts.temperature || 0.7);
  const seed = Number(opts.seed || 42);
  const whisperModel = opts.model || 'small';
  const skipWhisper = Boolean(opts['skip-whisper']);
  const allowLowScore = Boolean(opts['allow-low-score']);
  const tidyPausesAll = Boolean(opts['tidy-pauses']);
  const voiceFx = opts['voice-fx'] || state.config.voiceFx || 'none';

  const cuesPath = path.join(projectDir, 'cues.json');
  const pronouncePath = path.join(projectDir, 'pronounce.json');
  if (!fs.existsSync(cuesPath)) {
    throw new Error(`Thiếu cues.json tại ${cuesPath}. Chạy stage "script" trước.`);
  }

  const cues = JSON.parse(fs.readFileSync(cuesPath, 'utf8'));
  const pronounce = fs.existsSync(pronouncePath) ? JSON.parse(fs.readFileSync(pronouncePath, 'utf8')) : {};

  // 1. Check CIT health & voice
  const health = await citHealth(baseUrl);
  if (!health.ok) throw new Error(`CIT /health không sẵn sàng (status=${health.status}).`);
  if (!health.supportsVi) throw new Error(`Model CIT không hỗ trợ tiếng Việt.`);

  const voices = extractVoiceIds(await citVoices(baseUrl));
  const voiceId = opts.voice || state.config.voice || voices[0];
  if (!voiceId) throw new Error('Không có voice_id nào khả dụng từ CIT /voices.');
  if (voices.length > 0 && !voices.includes(voiceId)) {
    throw new Error(`voice_id "${voiceId}" không hợp lệ. Các giọng hiện có: ${voices.join(', ')}`);
  }

  // Validate tags upfront
  for (const cue of cues) {
    if (cue.silent) continue;
    const tagErrs = validateVoiceTags(cue.text, { supportsEmotions: health.supportsEmotions });
    if (tagErrs.length) throw new Error(`Cue ${cue.n}: ${tagErrs.join(' ')}`);
  }

  const voiceDir = path.join(projectDir, 'voice');
  const partsDir = path.join(voiceDir, 'parts');
  const paddedDir = path.join(voiceDir, 'padded');
  fs.mkdirSync(partsDir, { recursive: true });
  fs.mkdirSync(paddedDir, { recursive: true });

  const manifestPath = path.join(voiceDir, 'manifest.json');
  const oldManifest = fs.existsSync(manifestPath)
    ? JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
    : { cues: {} };

  const targetSampleRate = health.sampleRate || 24000;
  const manifest = {
    engine: health.engine,
    sampleRate: targetSampleRate,
    voiceId,
    speed,
    temperature,
    seed,
    generatedAt: new Date().toISOString(),
    cues: {},
  };

  const timingCues = [];
  const paddedFiles = [];
  let cursorFrame = 0;

  // 2a. Sequential generation + per-cue SHA-256 cache
  const prepared = [];
  const wavsToAlign = [];

  for (const cue of cues) {
    const nn = String(cue.n).padStart(2, '0');
    const paddedWav = path.join(paddedDir, `${nn}.wav`);

    if (cue.silent) {
      prepared.push({ cue, nn, paddedWav, silent: true });
      continue;
    }

    const pronouncedText = applyPronunciation(cue.text, pronounce);
    const preset = PROSODY_PRESETS[cue.prosody] || PROSODY_PRESETS.natural;
    const cueSpeed = Number((speed * (cue.speedMul || preset.speedMul)).toFixed(3));
    const cuePitch = cue.pitch || preset.pitch;
    const cueEffect = cue.effect || 'none';
    const cueMaxSeconds = Number(cue.maxSeconds || 0);
    const cueTidy = Boolean(cue.tidyPauses || tidyPausesAll || cueMaxSeconds > 0);
    const cacheKey = sha256Text(
      JSON.stringify({
        pronouncedText,
        voiceId,
        speed: cueSpeed,
        pitch: cuePitch,
        temperature,
        seed,
        engine: health.engine,
        effect: cueEffect,
        maxSeconds: cueMaxSeconds,
        tidy: cueTidy,
      })
    );
    const partWav = path.join(partsDir, `${nn}.wav`);
    const cachedEntry = oldManifest.cues?.[String(cue.n)];

    let hitCache = false;
    if (cachedEntry?.cacheKey === cacheKey && fs.existsSync(partWav) && fs.statSync(partWav).size > 44) {
      hitCache = true;
    } else {
      console.log(`[voice] Sinh giọng cue ${cue.n}/${cues.length} [${cue.prosody || 'natural'}] (${pronouncedText.slice(0, 48)}...)`);
      const res = await citGenerate({
        baseUrl,
        text: pronouncedText,
        voiceId,
        speed: cueSpeed,
        pitch: cuePitch,
        temperature,
        seed,
        language: 'vi',
      });
      fs.writeFileSync(partWav, res.wavBuffer);
      if (cueTidy) {
        const fitRes = await fitAudioToSlot(partWav, partWav, {
          slotSec: cueMaxSeconds,
          maxPause: Number(cue.maxPause || 0.3),
        });
        if (fitRes.factor > 1.0005 || fitRes.rawSec - fitRes.finalSec > 0.05) {
          console.log(`[voice] fit cue ${cue.n}: ${fitRes.rawSec.toFixed(2)}s -> ${fitRes.finalSec.toFixed(2)}s (${fitRes.status}, x${fitRes.factor})`);
        }
      }
      if (cueEffect && cueEffect !== 'none') {
        await applyAudioEffects(partWav, partWav, { preset: cueEffect });
        console.log(`[voice] fx cue ${cue.n}: preset="${cueEffect}"`);
      }
      // Persist cache entry immediately so interruptions never lose generated audio
      oldManifest.cues = oldManifest.cues || {};
      oldManifest.cues[String(cue.n)] = { cacheKey, partFile: `voice/parts/${nn}.wav` };
      fs.writeFileSync(manifestPath, JSON.stringify({ ...manifest, cues: oldManifest.cues }, null, 2) + '\n', 'utf8');
    }

    const probed = await probeAudioDuration(partWav);
    const needsAlign = !skipWhisper && !(hitCache && cachedEntry?.alignment);
    if (needsAlign) wavsToAlign.push(partWav);
    prepared.push({
      cue, nn, partWav, paddedWav, silent: false,
      pronouncedText, cacheKey, hitCache, cachedEntry, speechSec: probed.duration,
    });
  }

  // 2b. Single-load batch Whisper alignment for all newly generated cues
  let batchWhisper = {};
  if (wavsToAlign.length > 0) {
    console.log(`[voice] Chạy faster-whisper (${whisperModel}) đo độ khớp & mốc từng từ cho ${wavsToAlign.length} cue...`);
    batchWhisper = await runWhisperBatchAlign(wavsToAlign, { model: whisperModel, language: 'vi' });
  }

  // 2c. Score, pad to exact 30fps frame boundaries, and build voice.timing.json
  for (const item of prepared) {
    const { cue, nn, paddedWav } = item;
    if (item.silent) {
      const frames = Math.max(1, Math.round(Number(cue.seconds || 2) * fps));
      const exactSec = frames / fps;
      await generateSilenceWav(paddedWav, exactSec, targetSampleRate);
      paddedFiles.push(paddedWav);
      timingCues.push({
        n: cue.n,
        section: cue.section || '',
        silent: true,
        audio: cue.audio || 'nat',
        text: '',
        startFrame: cursorFrame,
        frames,
        speechFrames: 0,
        pauseFrames: frames,
        score: 1.0,
        words: [],
      });
      cue.frames = frames;
      cursorFrame += frames;
      continue;
    }

    const { partWav, pronouncedText, cacheKey, hitCache, cachedEntry, speechSec } = item;
    const speechFrames = Math.max(1, Math.ceil(speechSec * fps));
    const pauseSec = Number(cue.pauseAfter ?? 0.6);
    const pauseFrames = Math.max(0, Math.round(pauseSec * fps));
    const totalCueFrames = speechFrames + pauseFrames;
    const totalCueSec = totalCueFrames / fps;

    let alignResult;
    if (skipWhisper) {
      alignResult = alignWordsToScript(cue.text, [], speechSec, fps);
      alignResult.score = 1.0;
    } else if (hitCache && cachedEntry?.alignment) {
      alignResult = cachedEntry.alignment;
    } else {
      const whisper = batchWhisper[partWav];
      const alignOrig = alignWordsToScript(cue.text, whisper.words, speechSec, fps);
      const alignPron = alignWordsToScript(pronouncedText, whisper.words, speechSec, fps);
      const bestScore = Math.max(alignOrig.score, alignPron.score);
      alignResult = {
        score: bestScore,
        recognizedText: whisper.text,
        words: alignOrig.words,
      };
    }

    if (alignResult.score < 0.4 && !allowLowScore) {
      throw new Error(
        `[BLOCK] Cue ${cue.n} điểm khớp Whisper quá thấp (${alignResult.score} < 0.4). Lời gốc: "${cue.text}" | Whisper nghe: "${alignResult.recognizedText || ''}"`
      );
    }
    if (alignResult.score < 0.65) {
      console.log(`[WARN] Cue ${cue.n} điểm khớp Whisper thấp (${alignResult.score} < 0.65) | nghe: "${alignResult.recognizedText || ''}"`);
    }

    await padAudioToExactDuration(partWav, paddedWav, totalCueSec, targetSampleRate);
    paddedFiles.push(paddedWav);

    const globalWords = alignResult.words.map((w) => ({
      text: w.text,
      startFrame: cursorFrame + w.startFrame,
      endFrame: cursorFrame + w.endFrame,
      matched: w.matched,
    }));

    timingCues.push({
      n: cue.n,
      section: cue.section || '',
      chapterStamp: cue.chapterStamp || null,
      prosody: cue.prosody || 'natural',
      silent: false,
      text: cue.text,
      pronouncedText,
      startFrame: cursorFrame,
      frames: totalCueFrames,
      speechFrames,
      pauseFrames,
      score: alignResult.score,
      recognizedText: alignResult.recognizedText || '',
      words: globalWords,
    });

    manifest.cues[String(cue.n)] = {
      cacheKey,
      partFile: `voice/parts/${nn}.wav`,
      speechSec: Number(speechSec.toFixed(3)),
      frames: totalCueFrames,
      alignment: alignResult,
    };

    cue.frames = totalCueFrames;
    cursorFrame += totalCueFrames;
  }

  // 3. Concat padded frame-aligned WAVs into master voice.wav
  const concatListPath = path.join(voiceDir, 'concat.txt');
  fs.writeFileSync(
    concatListPath,
    paddedFiles.map((f) => `file '${f.replace(/'/g, "'\\''")}'`).join('\n') + '\n',
    'utf8'
  );
  const masterWav = path.join(voiceDir, 'voice.wav');
  await runCmd(getFfmpegPath(), [
    '-y',
    '-f', 'concat', '-safe', '0', '-i', concatListPath,
    '-c:a', 'pcm_s16le', '-ar', String(targetSampleRate),
    masterWav,
  ]);
  if (voiceFx && voiceFx !== 'none') {
    await applyAudioEffects(masterWav, masterWav, { preset: voiceFx });
    console.log(`[voice] Áp dụng hậu kỳ giọng đọc (master voiceFx="${voiceFx}") -> voice.wav`);
  }

  const timing = {
    version: 1,
    fps,
    sampleRate: targetSampleRate,
    engine: health.engine,
    voiceId,
    totalFrames: cursorFrame,
    totalSeconds: Number((cursorFrame / fps).toFixed(3)),
    cues: timingCues,
  };

  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  fs.writeFileSync(path.join(voiceDir, 'voice.timing.json'), JSON.stringify(timing, null, 2) + '\n', 'utf8');
  // Write locked frame counts back to cues.json
  fs.writeFileSync(cuesPath, JSON.stringify(cues, null, 2) + '\n', 'utf8');
  markStageDone(id, 'voice');

  const minScore = Math.min(...timingCues.filter((c) => !c.silent).map((c) => c.score), 1);
  appendRun(id, {
    stage: 'voice',
    actor: 'runner',
    startedAt,
    finishedAt: new Date().toISOString(),
    status: 'ok',
    checks: {
      cues: timingCues.length,
      totalFrames: cursorFrame,
      totalSeconds: timing.totalSeconds,
      minAlignScore: minScore,
      engine: health.engine,
      voiceId,
    },
    artifacts: ['voice/voice.wav', 'voice/voice.timing.json', 'voice/manifest.json', 'cues.json'],
  });

  console.log(`[voice] Hoàn tất: ${timingCues.length} cue, ${cursorFrame} frame (${timing.totalSeconds}s), min score=${minScore}.`);
  return timing;
}
