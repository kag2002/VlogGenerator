import fs from 'node:fs';
import path from 'node:path';
import { VENV_PYTHON, VLOG_DIR } from '../utils/paths.js';
import { runCmd } from '../utils/exec.js';

export function haversineKm(gps1, gps2) {
  if (!gps1 || !gps2) return 0;
  const toRad = (d) => (d * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(gps2[0] - gps1[0]);
  const dLon = toRad(gps2[1] - gps1[1]);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(gps1[0])) * Math.cos(toRad(gps2[0])) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function clusterMediaIntoEvents(mediaItems, { timeGapMinutes = 45, gpsGapKm = 1.5 } = {}) {
  const sorted = [...mediaItems].sort((a, b) => (a.takenAt || '').localeCompare(b.takenAt || ''));
  const clusters = [];
  let cur = [];

  for (const item of sorted) {
    if (cur.length === 0) {
      cur.push(item);
      continue;
    }
    const prev = cur[cur.length - 1];
    const tPrev = prev.takenAt ? new Date(prev.takenAt).getTime() : 0;
    const tCur = item.takenAt ? new Date(item.takenAt).getTime() : 0;
    const gapMin = Math.abs(tCur - tPrev) / 60000;
    const distKm = haversineKm(prev.gps, item.gps);

    if (gapMin > timeGapMinutes || distKm > gpsGapKm) {
      clusters.push(cur);
      cur = [item];
    } else {
      cur.push(item);
    }
  }
  if (cur.length > 0) clusters.push(cur);
  return clusters;
}

export async function analyzeMediaSignals(mediaItems, sourceRoot) {
  if (!fs.existsSync(VENV_PYTHON)) return {};
  const pyScript = path.join(VLOG_DIR, 'src', 'python', 'analyze_media.py');
  if (!fs.existsSync(pyScript)) return {};
  const payload = mediaItems.map((m) => ({
    id: m.id,
    type: m.type,
    path: m.proxyPath || path.join(sourceRoot, m.path),
    duration: m.duration,
  }));
  try {
    const { stdout } = await runCmd(VENV_PYTHON, [pyScript], {
      input: JSON.stringify(payload),
    });
    return JSON.parse(stdout);
  } catch {
    return {};
  }
}

export async function buildAutoMediaIndex(ingestData, opts = {}) {
  const clusters = clusterMediaIntoEvents(ingestData.media, opts);
  const signals = opts.skipPythonSignals ? {} : await analyzeMediaSignals(ingestData.media, ingestData.sourceRoot);

  const mediaList = ingestData.media.map((m) => ({
    id: m.id,
    path: m.path,
    type: m.type,
    takenAt: m.takenAt,
    timeSource: m.timeSource,
    duration: m.duration,
    width: m.width,
    height: m.height,
    fps: m.fps,
    rotation: m.rotation,
    hasAudio: m.hasAudio,
    gps: m.gps,
    sha1: m.sha1,
  }));

  const events = clusters.map((group, idx) => {
    const eventId = `e${String(idx + 1).padStart(2, '0')}`;
    const segments = [];
    let sNum = 0;

    for (const m of group) {
      const sig = signals[m.id] || {};
      if (sig.duplicateOf) continue;
      if (m.type === 'image') {
        sNum++;
        segments.push({
          id: `${eventId}s${String(sNum).padStart(2, '0')}`,
          media: m.id,
          in: 0,
          out: 4.0,
          label: `Ảnh ${m.path}`,
          quality: sig.quality ?? 0.8,
          speech: false,
          focus: [0.5, 0.45],
        });
      } else {
        const scenes = sig.scenes?.length ? sig.scenes : [[0, m.duration || 3.0]];
        for (const [sIn, sOut] of scenes) {
          if (sOut - sIn < 0.5) continue;
          sNum++;
          segments.push({
            id: `${eventId}s${String(sNum).padStart(2, '0')}`,
            media: m.id,
            in: Number(sIn.toFixed(2)),
            out: Number(sOut.toFixed(2)),
            label: `Cảnh ${m.path} (${sIn.toFixed(1)}s-${sOut.toFixed(1)}s)`,
            quality: sig.quality ?? 0.8,
            speech: Boolean(sig.speech),
            focus: [0.5, 0.45],
          });
        }
      }
    }

    return {
      id: eventId,
      title: `Sự kiện ${idx + 1} (${(group[0].takenAt || '').slice(0, 10)})`,
      start: group[0].takenAt || null,
      end: group[group.length - 1].takenAt || null,
      location: null,
      people: [],
      tags: ['auto'],
      summary: `${group.length} tư liệu (cần agent đặt tên từ contact sheet)`,
      importance: 0.75,
      source: 'auto',
      segments,
    };
  });

  return {
    version: 1,
    root: '.',
    timezone: '+07:00',
    sourceAdapter: 'auto',
    media: mediaList,
    events,
  };
}
