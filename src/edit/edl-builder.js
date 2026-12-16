import { splitTextIntoCaptionChunks, wrapCaptionLines } from '../overlays/components.js';

function pickHighlight(chunkText, highlightTerms = []) {
  for (const h of highlightTerms) {
    const escaped = h.word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const strictCase = /^[A-Z0-9]{2,}$/.test(h.word) || h.word.includes('AI');
    const re = new RegExp(`(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`, strictCase ? 'u' : 'iu');
    if (re.test(chunkText)) {
      return h;
    }
  }
  return null;
}

const DEFAULT_HIGHLIGHTS = [
  { word: 'AI Thực chiến', color: 'yellow' },
  { word: 'NASA Space Apps Challenge', color: 'yellow' },
  { word: 'VinUni', color: 'cyan' },
  { word: 'hackathon', color: 'pink' },
  { word: 'lab coach', color: 'cyan' },
  { word: 'Vin Live Band', color: 'pink' },
  { word: 'Halloween', color: 'pink' },
  { word: 'vùng an toàn', color: 'yellow' },
  { word: 'một nghìn học viên', color: 'yellow' },
  { word: 'hai mươi tháng mười một', color: 'cyan' },
  { word: 'AI', color: 'yellow' },
];

export function buildEdlFromPlan({
  mediaIndex,
  shotsPlan,
  voiceTiming,
  width = 1920,
  height = 1080,
  fps = 30,
  highlightTerms = DEFAULT_HIGHLIGHTS,
}) {
  const mediaMap = new Map(mediaIndex.media.map((m) => [m.id, m]));
  const segMap = new Map();
  const eventBySeg = new Map();
  for (const ev of mediaIndex.events) {
    for (const seg of ev.segments) {
      segMap.set(seg.id, seg);
      eventBySeg.set(seg.id, ev);
    }
  }

  const clips = [];
  const overlays = [];
  let prevEventId = null;
  const seenEventTitles = new Set();

  for (const tc of voiceTiming.cues) {
    const cueStart = tc.startFrame;
    const cueFrames = tc.frames;
    const cueEnd = cueStart + cueFrames;
    const planned = shotsPlan.cues[String(tc.n)] || [];
    if (planned.length === 0) {
      throw new Error(`EDL builder: Cue ${tc.n} không có shot nào trong shots.plan.json.`);
    }

    const isMontage = Boolean(planned.length >= 10 && cueFrames / planned.length <= 6);

    // Distribute cueFrames across planned shots
    const count = planned.length;
    const rawLens = [];
    if (isMontage) {
      // Exact ~0.1s (3 frames) per clip in montage
      let rem = cueFrames;
      for (let i = 0; i < count; i++) {
        const len = i === count - 1 ? rem : Math.max(1, Math.round(rem / (count - i)));
        rawLens.push(len);
        rem -= len;
      }
    } else {
      // Split proportionally to available duration, snapping cut points right before word starts when possible
      const weights = planned.map((sh) => {
        const seg = segMap.get(sh.segment);
        const media = seg ? mediaMap.get(seg.media) : null;
        if (!seg || !media) return 3.0;
        const avail = media.type === 'image' ? 4.0 : Math.min(5.0, Math.max(1.5, (seg.out || media.duration || 3) - (seg.in || 0)));
        return avail;
      });
      const totalW = weights.reduce((a, b) => a + b, 0) || 1;
      let rem = cueFrames;
      for (let i = 0; i < count; i++) {
        let len = i === count - 1 ? rem : Math.max(12, Math.round((cueFrames * weights[i]) / totalW));
        const seg = segMap.get(planned[i].segment);
        const media = seg ? mediaMap.get(seg.media) : null;
        if (media?.type === 'image' && i < count - 1 && len > 140) {
          len = 140;
        }
        // Avoid leaving last shot < 12 frames
        const minRest = (count - 1 - i) * 12;
        if (rem - len < minRest) len = Math.max(12, rem - minRest);
        rawLens.push(len);
        rem -= len;
      }
      // If last shot is a still image and > 148 frames, shift overflow back to earlier video shots
      if (count > 1 && rawLens[count - 1] > 148) {
        const lastSeg = segMap.get(planned[count - 1].segment);
        const lastMedia = lastSeg ? mediaMap.get(lastSeg.media) : null;
        if (lastMedia?.type === 'image') {
          let overflow = rawLens[count - 1] - 145;
          rawLens[count - 1] = 145;
          for (let i = 0; i < count - 1 && overflow > 0; i++) {
            const s = segMap.get(planned[i].segment);
            const m = s ? mediaMap.get(s.media) : null;
            if (m?.type === 'video') {
              rawLens[i] += overflow;
              overflow = 0;
            }
          }
          if (overflow > 0) rawLens[0] += overflow;
        }
      }
    }

    // Refine interior cut boundaries to align 2 frames before nearest word start (never mid-word)
    if (!isMontage && count > 1 && Array.isArray(tc.words) && tc.words.length > 2) {
      let pos = cueStart;
      for (let i = 0; i < count - 1; i++) {
        const targetCut = pos + rawLens[i];
        let bestWord = null;
        let bestDist = Infinity;
        for (const w of tc.words) {
          const candidateCut = Math.max(pos + 12, w.startFrame - 2);
          const dist = Math.abs(candidateCut - targetCut);
          if (dist < bestDist && dist <= 24) {
            bestDist = dist;
            bestWord = candidateCut;
          }
        }
        if (bestWord !== null) {
          const delta = bestWord - targetCut;
          if (rawLens[i] + delta >= 12 && rawLens[i + 1] - delta >= 12) {
            rawLens[i] += delta;
            rawLens[i + 1] -= delta;
          }
        }
        pos += rawLens[i];
      }
    }

    let cursor = cueStart;
    for (let i = 0; i < count; i++) {
      const sh = planned[i];
      const seg = segMap.get(sh.segment);
      const media = mediaMap.get(seg.media);
      const ev = eventBySeg.get(sh.segment);
      const len = rawLens[i];
      const clipStart = cursor;
      const clipEnd = cursor + len;
      cursor = clipEnd;

      const isImage = media.type === 'image';
      const durSec = len / fps;
      let srcIn = isImage ? 0 : Number(seg.in || 0);
      let speed = 1.0;

      if (!isImage && media.duration) {
        const avail = Math.max(0.1, media.duration - srcIn);
        if (durSec > avail) {
          // Try shifting srcIn earlier inside the same media if possible
          srcIn = Math.max(0, Number((media.duration - durSec - 0.05).toFixed(3)));
          const newAvail = Math.max(0.1, media.duration - srcIn);
          if (durSec > newAvail) {
            speed = Number(Math.max(0.75, Math.min(1.0, (newAvail - 0.04) / durSec)).toFixed(3));
          }
        }
      }

      const changedEvent = prevEventId !== null && ev && ev.id !== prevEventId && !isMontage && len >= 30;
      const transition = changedEvent
        ? { type: 'xfade', frames: 10 }
        : { type: 'cut', frames: 0 };

      let audio;
      if (isImage) {
        audio = { mode: 'mute', gainDb: -99 };
      } else if (sh.audio === 'nat' || (tc.silent && tc.audio === 'nat')) {
        audio = { mode: 'nat', gainDb: 0 };
      } else if (sh.audio === 'mute') {
        audio = { mode: 'mute', gainDb: -99 };
      } else {
        audio = { mode: 'duck', gainDb: -20 };
      }

      clips.push({
        cue: tc.n,
        start: clipStart,
        end: clipEnd,
        segment: seg.id,
        media: media.id,
        srcIn: Number(srcIn.toFixed(3)),
        speed,
        fit: 'cover',
        focus: seg.focus || [0.5, 0.45],
        kenBurns: isImage
          ? { startScale: 1.0, endScale: 1.1, focus: seg.focus || [0.5, 0.42] }
          : null,
        allowShort: isMontage ? true : undefined,
        transition,
        audio,
      });

      // Add EventTitle once when entering a major new event (skip montage)
      if (!isMontage && ev && !seenEventTitles.has(ev.id) && len >= 45 && !tc.silent) {
        seenEventTitles.add(ev.id);
        const titleDur = Math.min(75, Math.max(45, len - 10));
        overlays.push({
          type: 'EventTitle',
          cue: tc.n,
          start: clipStart + 6,
          end: Math.min(clipEnd - 2, clipStart + 6 + titleDur),
          props: {
            title: ev.title,
            accent: seenEventTitles.size % 3 === 0 ? 'pink' : seenEventTitles.size % 2 === 0 ? 'cyan' : 'yellow',
          },
        });
      }

      if (ev) prevEventId = ev.id;
    }

    // Build word-synced Captions for spoken cues (<= 2 lines x 42 chars, strictly non-overlapping)
    if (!tc.silent && tc.text && tc.speechFrames > 0) {
      const displayText = tc.text.replace(/\[[^\]]+\]/g, '').replace(/\s+/g, ' ').trim();
      const chunks = splitTextIntoCaptionChunks(displayText, 42, 2);
      const words = tc.words || [];
      let wIdx = 0;
      const cueCaptions = [];

      for (let ci = 0; ci < chunks.length; ci++) {
        const chunkWords = chunks[ci];
        const chunkStr = chunkWords.join(' ');
        const lines = wrapCaptionLines(chunkStr, 42, 2);
        const startWord = words[wIdx];
        const endWord = words[Math.min(words.length - 1, wIdx + chunkWords.length - 1)];
        wIdx += chunkWords.length;

        let sFrame;
        let eFrame;
        if (startWord && endWord) {
          sFrame = startWord.startFrame;
          eFrame = Math.max(sFrame + 10, endWord.endFrame + 2);
        } else {
          const span = Math.max(10, Math.floor(tc.speechFrames / chunks.length));
          sFrame = cueStart + ci * span;
          eFrame = ci === chunks.length - 1 ? cueStart + tc.speechFrames : sFrame + span;
        }
        eFrame = Math.min(cueEnd, eFrame);
        cueCaptions.push({
          type: 'Caption',
          cue: tc.n,
          start: sFrame,
          end: eFrame,
          props: {
            text: chunkStr,
            lines,
            highlight: pickHighlight(chunkStr, highlightTerms),
          },
        });
      }

      // Guarantee strict non-overlap between consecutive caption overlays
      for (let ci = 0; ci < cueCaptions.length; ci++) {
        if (ci > 0 && cueCaptions[ci].start < cueCaptions[ci - 1].end) {
          cueCaptions[ci - 1].end = cueCaptions[ci].start;
        }
        if (cueCaptions[ci].end > cueCaptions[ci].start) {
          overlays.push(cueCaptions[ci]);
        }
      }
    }
  }

  // Optional MiniMap if media has >= 2 distinct GPS points
  const gpsPoints = [];
  for (const m of mediaIndex.media) {
    if (Array.isArray(m.gps) && m.gps.length === 2) {
      const prev = gpsPoints[gpsPoints.length - 1];
      if (!prev || Math.hypot(prev[0] - m.gps[0], prev[1] - m.gps[1]) > 0.002) {
        gpsPoints.push(m.gps);
      }
    }
  }
  if (gpsPoints.length >= 2 && voiceTiming.totalFrames > 300) {
    overlays.push({
      type: 'MiniMap',
      cue: voiceTiming.cues[Math.min(2, voiceTiming.cues.length - 1)]?.n || 1,
      start: Math.min(180, Math.floor(voiceTiming.totalFrames * 0.15)),
      end: Math.min(270, Math.floor(voiceTiming.totalFrames * 0.15) + 90),
      props: {
        points: gpsPoints.slice(0, 12),
        label: 'Hành trình Hà Nội · VinUni',
      },
    });
  }

  return {
    fps,
    width,
    height,
    duration: voiceTiming.totalFrames,
    clips,
    overlays,
  };
}
