import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ffmpegStatic from 'ffmpeg-static';
import ffprobeStatic from 'ffprobe-static';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const VLOG_DIR = path.resolve(__dirname, '..', '..');
export const DEFAULT_SOURCE_ROOT = path.resolve(VLOG_DIR, '..');
export const PROJECTS_DIR = path.join(VLOG_DIR, 'projects');
export const CACHE_DIR = path.join(VLOG_DIR, '.cache');
export const VENV_DIR = path.join(VLOG_DIR, '.venv');
export const VENV_PYTHON = path.join(VENV_DIR, 'bin', 'python');
export const SOURCE_MANIFEST_PATH = path.join(VLOG_DIR, 'source-manifest.json');

export const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.heic', '.webp']);
export const VIDEO_EXTS = new Set(['.mp4', '.mov', '.mkv', '.avi', '.m4v']);
export const AUDIO_EXTS = new Set(['.mp3', '.wav', '.m4a', '.aac', '.flac']);
export const MEDIA_EXTS = new Set([...IMAGE_EXTS, ...VIDEO_EXTS, ...AUDIO_EXTS]);

export function getFfmpegPath() {
  if (process.env.FFMPEG) return process.env.FFMPEG;
  if (ffmpegStatic && fs.existsSync(ffmpegStatic)) return ffmpegStatic;
  return 'ffmpeg';
}

export function getFfprobePath() {
  if (process.env.FFPROBE) return process.env.FFPROBE;
  if (ffprobeStatic?.path && fs.existsSync(ffprobeStatic.path)) return ffprobeStatic.path;
  return 'ffprobe';
}

export function getChromePath() {
  if (process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH)) {
    return process.env.CHROME_PATH;
  }
  const candidates = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

export function getProjectDir(id) {
  return path.join(PROJECTS_DIR, id);
}

export function resolveSourceRoot(sourceOpt) {
  if (!sourceOpt || sourceOpt === '.') return DEFAULT_SOURCE_ROOT;
  return path.isAbsolute(sourceOpt) ? sourceOpt : path.resolve(DEFAULT_SOURCE_ROOT, sourceOpt);
}

export function getCitBaseUrl() {
  return (process.env.CIT_BASE_URL || 'http://127.0.0.1:8001').replace(/\/$/, '');
}

export function getCitHeaders() {
  const headers = {};
  if (process.env.CIT_API_KEY) {
    headers['Authorization'] = `Bearer ${process.env.CIT_API_KEY}`;
  }
  return headers;
}
