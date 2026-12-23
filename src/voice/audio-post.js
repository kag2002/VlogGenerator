import fs from 'node:fs';
import path from 'node:path';
import { VENV_PYTHON, VLOG_DIR, getFfmpegPath } from '../utils/paths.js';
import { runCmd } from '../utils/exec.js';

const EFFECTS_SCRIPT = path.join(VLOG_DIR, 'src', 'python', 'audio_effects.py');
const FIT_SCRIPT = path.join(VLOG_DIR, 'src', 'python', 'audio_fit.py');
const SEPARATE_SCRIPT = path.join(VLOG_DIR, 'src', 'python', 'separate_stems.py');

export async function listVoiceEffectPresets() {
  const { stdout } = await runCmd(VENV_PYTHON, [EFFECTS_SCRIPT, '--list-presets']);
  return JSON.parse(stdout);
}

export async function applyAudioEffects(inPath, outPath, { preset = 'vlog_clean', chain = null } = {}) {
  if ((!chain || chain.length === 0) && (!preset || preset === 'none')) {
    if (path.resolve(inPath) !== path.resolve(outPath)) {
      fs.copyFileSync(inPath, outPath);
    }
    return { ok: true, preset: 'none', effects: 0 };
  }
  const args = [EFFECTS_SCRIPT, '--in', inPath, '--out', outPath];
  if (chain && chain.length > 0) {
    args.push('--chain-json', JSON.stringify(chain));
  } else {
    args.push('--preset', preset);
  }
  const { stdout } = await runCmd(VENV_PYTHON, args);
  return JSON.parse(stdout);
}

export async function fitAudioToSlot(inPath, outPath, { slotSec = 0, maxPause = 0.3, maxFactor = 1.35 } = {}) {
  const args = [
    FIT_SCRIPT,
    '--in', inPath,
    '--out', outPath,
    '--slot', String(slotSec || 0),
    '--max-pause', String(maxPause),
    '--max-factor', String(maxFactor),
    '--ffmpeg', getFfmpegPath(),
  ];
  const { stdout } = await runCmd(VENV_PYTHON, args);
  return JSON.parse(stdout);
}

export async function separateAudioStems(inPath, { modelPath, vocalsPath, backgroundPath } = {}) {
  if (!modelPath) {
    throw new Error('Cần truyền modelPath trỏ tới file UVR-MDX-NET-Voc_FT.onnx local.');
  }
  const args = [
    SEPARATE_SCRIPT,
    '--model', modelPath,
    '--in', inPath,
    '--vocals', vocalsPath,
    '--background', backgroundPath,
    '--ffmpeg', getFfmpegPath(),
  ];
  const { stdout } = await runCmd(VENV_PYTHON, args);
  return JSON.parse(stdout);
}
