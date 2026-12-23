import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { VENV_DIR, VENV_PYTHON, VLOG_DIR, getFfmpegPath } from '../utils/paths.js';

export async function runSetup({ model = 'small', skipModelDownload = false } = {}) {
  console.log('=== Vlog Studio Setup ===');

  // 1. Ensure ffmpeg-static binary exists
  const ffmpeg = getFfmpegPath();
  if (!fs.existsSync(ffmpeg) && ffmpeg !== 'ffmpeg') {
    const installScript = path.join(VLOG_DIR, 'node_modules', 'ffmpeg-static', 'install.js');
    if (fs.existsSync(installScript)) {
      console.log('[1/4] Tải binary ffmpeg-static...');
      execFileSync(process.execPath, [installScript], { stdio: 'inherit', cwd: VLOG_DIR });
    }
  } else {
    console.log(`[1/4] ffmpeg sẵn sàng: ${ffmpeg}`);
  }

  // 2. Create Python 3.12 venv via uv (idempotent)
  if (!fs.existsSync(VENV_PYTHON)) {
    console.log('[2/4] Tạo Python 3.12 venv trong vlog/.venv bằng uv...');
    execFileSync('uv', ['venv', '--python', '3.12', VENV_DIR], { stdio: 'inherit', cwd: VLOG_DIR });
  } else {
    console.log(`[2/4] Đã có vlog/.venv: ${VENV_PYTHON}`);
  }

  // 3. Install Python packages (idempotent)
  console.log('[3/4] Cài đặt faster-whisper, scenedetect, opencv-python-headless, pillow, pillow-heif, pedalboard, soundfile...');
  execFileSync(
    'uv',
    [
      'pip', 'install', '--python', VENV_PYTHON,
      'faster-whisper>=1.1.0',
      'scenedetect[opencv]>=0.6.4',
      'pillow>=10.0.0',
      'pillow-heif>=0.18.0',
      'pedalboard>=0.9.0',
      'soundfile>=0.12.0',
    ],
    { stdio: 'inherit', cwd: VLOG_DIR }
  );

  // 4. Pre-warm Whisper model if requested
  if (!skipModelDownload) {
    console.log(`[4/4] Kiểm tra / tải trước model faster-whisper "${model}"...`);
    execFileSync(
      VENV_PYTHON,
      ['-c', `from faster_whisper import WhisperModel; WhisperModel("${model}", device="cpu", compute_type="int8"); print("Model ${model} ready")`],
      { stdio: 'inherit', cwd: VLOG_DIR }
    );
  } else {
    console.log('[4/4] Bỏ qua bước tải trước model Whisper (--skip-model).');
  }

  console.log('Setup hoàn tất.');
}
