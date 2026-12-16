import fs from 'node:fs';

function parseTimeSec(str) {
  const clean = String(str).trim();
  const parts = clean.split(':').map(Number);
  if (parts.some((n) => Number.isNaN(n))) return null;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return null;
}

function parseTimeRange(rangeStr, maxDuration) {
  const s = String(rangeStr).trim().replace(/[–—]/g, '-');
  const m = s.match(/(\d+:\d+(?::\d+)?)\s*-\s*(\d+:\d+(?::\d+)?)/);
  if (m) {
    const start = parseTimeSec(m[1]);
    const end = parseTimeSec(m[2]);
    if (start !== null && end !== null && end > start) {
      return [
        Math.max(0, Math.min(start, maxDuration)),
        Math.max(0, Math.min(end, maxDuration)),
      ];
    }
  }
  const single = parseTimeSec(s);
  if (single !== null && maxDuration > 0) {
    const start = Math.max(0, Math.min(single, Math.max(0, maxDuration - 1)));
    const end = Math.min(maxDuration, start + 3);
    return [start, end];
  }
  return [0, maxDuration];
}

export function parseMediaIndexMarkdown(mdText) {
  const beats = [];
  const images = new Map();
  const videos = new Map();

  // Section 1: Beats
  const sec1Match = mdText.match(/## 1\.[^\n]*\n([\s\S]*?)\n## 2\./);
  if (sec1Match) {
    const blocks = sec1Match[1].split(/\n### /).filter(Boolean);
    for (const block of blocks) {
      const lines = block.trim().split('\n');
      const header = lines[0].replace(/^###\s*/, '').trim();
      const hm = header.match(/^(\d+)\.\s*(.+?)\s*\((\d+)\s*file\)/);
      if (!hm) continue;
      const beatNum = parseInt(hm[1], 10);
      const title = hm[2].trim();
      const files = [];
      for (const line of lines.slice(1)) {
        const fm = line.match(/^\-\s*\*\*\[(Ảnh|Video)\]\*\*\s*`([^`]+)`(?:\s*\([^)]*\))?:\s*(.+)$/);
        if (fm) {
          files.push({ kind: fm[1], file: fm[2].trim(), summary: fm[3].trim() });
        }
      }
      beats.push({ beatNum, title, files });
    }
  }

  // Section 2: Images table
  const sec2Match = mdText.match(/## 2\.[^\n]*\n([\s\S]*?)\n## 3\./);
  if (sec2Match) {
    for (const line of sec2Match[1].split('\n')) {
      if (!line.startsWith('| `')) continue;
      const cols = line.split('|').slice(1, -1).map((c) => c.trim());
      if (cols.length >= 7) {
        const file = cols[0].replace(/`/g, '').trim();
        images.set(file, {
          file,
          storyBeat: cols[3],
          introCandidate: cols[4].toLowerCase() === 'có',
          summary: cols[5],
          notes: cols[6],
        });
      }
    }
  }

  // Section 3: Videos
  const sec3Match = mdText.match(/## 3\.[^\n]*\n([\s\S]*)$/);
  if (sec3Match) {
    const blocks = sec3Match[1].split(/\n### `([^`]+)`/).slice(1);
    for (let i = 0; i < blocks.length; i += 2) {
      const file = blocks[i].trim();
      const body = blocks[i + 1] || '';
      const getField = (label) => {
        const m = body.match(new RegExp(`- \\*\\*${label}:\\*\\*\\s*(.+)`));
        return m ? m[1].trim() : '';
      };
      const events = [];
      const evLines = body.split('\n').filter((l) => /^\s+-\s*`[^`]+`:/.test(l));
      for (const el of evLines) {
        const em = el.match(/^\s+-\s*`([^`]+)`:\s*(.+)$/);
        if (em) {
          events.push({ time: em[1].trim(), description: em[2].trim() });
        }
      }
      videos.set(file, {
        file,
        storyBeat: getField('Mục kịch bản'),
        summary: getField('Tóm tắt'),
        audioNotes: getField('Âm thanh gốc'),
        introCandidate: getField('Phù hợp intro 0\\.1s').toLowerCase() === 'có',
        notes: getField('Ghi chú'),
        events,
      });
    }
  }

  return { beats, images, videos };
}

export function buildMediaIndexFromMarkdown(mdPath, ingestData) {
  const mdText = fs.readFileSync(mdPath, 'utf8');
  const parsed = parseMediaIndexMarkdown(mdText);
  const mediaByPath = new Map(ingestData.media.map((m) => [m.path, m]));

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

  const events = [];
  for (const beat of parsed.beats) {
    // Skip beat 18 ("Không dùng") from active story events
    if (beat.beatNum === 18) continue;
    const eventId = `e${String(beat.beatNum).padStart(2, '0')}`;
    const segments = [];
    const timestamps = [];
    let segIdx = 0;

    for (const fEntry of beat.files) {
      const m = mediaByPath.get(fEntry.file);
      if (!m) continue;
      if (m.takenAt) timestamps.push(m.takenAt);

      if (m.type === 'image') {
        const imgInfo = parsed.images.get(fEntry.file);
        segIdx++;
        segments.push({
          id: `${eventId}s${String(segIdx).padStart(2, '0')}`,
          media: m.id,
          in: 0,
          out: 4.0,
          label: imgInfo?.summary || fEntry.summary,
          quality: imgInfo?.introCandidate ? 0.92 : 0.8,
          speech: false,
          focus: [0.5, 0.42],
          introCandidate: Boolean(imgInfo?.introCandidate),
          notes: imgInfo?.notes || '',
        });
      } else {
        const vidInfo = parsed.videos.get(fEntry.file);
        const dur = m.duration || 3.0;
        const audioLower = (vidInfo?.audioNotes || '').toLowerCase();
        const hasClearSpeechOrNat =
          audioLower.includes('nên giữ') ||
          audioLower.includes('tiếng nói rõ') ||
          audioLower.includes('tiếng đàn') ||
          audioLower.includes('guitar') ||
          audioLower.includes('ban nhạc') ||
          audioLower.includes('sân khấu');

        if (vidInfo && vidInfo.events.length > 0) {
          for (const ev of vidInfo.events) {
            const [sIn, sOut] = parseTimeRange(ev.time, dur);
            if (sOut - sIn < 0.35) continue;
            segIdx++;
            segments.push({
              id: `${eventId}s${String(segIdx).padStart(2, '0')}`,
              media: m.id,
              in: Number(sIn.toFixed(2)),
              out: Number(sOut.toFixed(2)),
              label: ev.description,
              quality: vidInfo.introCandidate ? 0.9 : 0.8,
              speech: hasClearSpeechOrNat,
              focus: [0.5, 0.45],
              introCandidate: Boolean(vidInfo.introCandidate),
              audioNotes: vidInfo.audioNotes || '',
            });
          }
        } else {
          segIdx++;
          segments.push({
            id: `${eventId}s${String(segIdx).padStart(2, '0')}`,
            media: m.id,
            in: 0,
            out: Number(dur.toFixed(2)),
            label: vidInfo?.summary || fEntry.summary,
            quality: vidInfo?.introCandidate ? 0.9 : 0.8,
            speech: hasClearSpeechOrNat,
            focus: [0.5, 0.45],
            introCandidate: Boolean(vidInfo?.introCandidate),
            audioNotes: vidInfo?.audioNotes || '',
          });
        }
      }
    }

    timestamps.sort();
    events.push({
      id: eventId,
      title: beat.title,
      start: timestamps[0] || null,
      end: timestamps[timestamps.length - 1] || null,
      location: null,
      people: [],
      tags: [`beat-${beat.beatNum}`],
      summary: beat.files.map((f) => f.file).join(', '),
      importance: [1, 2, 4, 8, 9, 10, 11, 16, 17].includes(beat.beatNum) ? 0.95 : 0.85,
      source: 'index',
      segments,
    });
  }

  return {
    version: 1,
    root: '.',
    timezone: '+07:00',
    sourceAdapter: 'MEDIA_INDEX.md',
    media: mediaList,
    events,
  };
}
