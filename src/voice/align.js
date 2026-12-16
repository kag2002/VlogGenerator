import { stripVoiceTags } from './cit-client.js';

export function normalizeToken(tok) {
  return String(tok || '')
    .toLowerCase()
    .normalize('NFC')
    .replace(/[^\p{L}\p{N}]/gu, '');
}

export function tokenizeWords(text) {
  return stripVoiceTags(text)
    .split(/\s+/)
    .map((raw) => ({ raw, norm: normalizeToken(raw) }))
    .filter((t) => t.norm.length > 0);
}

/**
 * Align Whisper word timestamps to the locked script words using LCS DP.
 * Returns { score, words: [{ text, startSec, endSec, startFrame, endFrame, matched }] }.
 */
export function alignWordsToScript(scriptText, whisperWords, totalDurationSec, fps = 30) {
  const target = tokenizeWords(scriptText);
  const rec = (whisperWords || [])
    .map((w) => ({
      raw: String(w.word || w.text || '').trim(),
      norm: normalizeToken(w.word || w.text || ''),
      start: Number(w.start ?? 0),
      end: Number(w.end ?? 0),
    }))
    .filter((w) => w.norm.length > 0);

  if (target.length === 0) {
    return { score: 1.0, words: [] };
  }

  const n = target.length;
  const m = rec.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));

  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      if (target[i - 1].norm === rec[j - 1].norm) {
        dp[i][j] = dp[i - 1][j - 1] + 1;
      } else {
        dp[i][j] = dp[i - 1][j] >= dp[i][j - 1] ? dp[i - 1][j] : dp[i][j - 1];
      }
    }
  }

  // Backtrack LCS matches: target index -> rec index
  const matchMap = new Map();
  let i = n;
  let j = m;
  while (i > 0 && j > 0) {
    if (target[i - 1].norm === rec[j - 1].norm) {
      matchMap.set(i - 1, j - 1);
      i--;
      j--;
    } else if (dp[i - 1][j] >= dp[i][j - 1]) {
      i--;
    } else {
      j--;
    }
  }

  const matchedCount = matchMap.size;
  const denom = Math.max(n, m, 1);
  const score = Number((matchedCount / denom).toFixed(3));

  // Build interpolated timestamps for any unmatched target words
  const words = new Array(n);
  for (let idx = 0; idx < n; idx++) {
    if (matchMap.has(idx)) {
      const r = rec[matchMap.get(idx)];
      words[idx] = {
        text: target[idx].raw,
        startSec: Math.max(0, Math.min(r.start, totalDurationSec)),
        endSec: Math.max(0, Math.min(Math.max(r.end, r.start + 0.05), totalDurationSec)),
        matched: true,
      };
    } else {
      words[idx] = { text: target[idx].raw, startSec: null, endSec: null, matched: false };
    }
  }

  // Interpolate gaps linearly between anchor points
  let prevAnchor = -1;
  for (let idx = 0; idx <= n; idx++) {
    const isAnchor = idx < n && words[idx].matched;
    if (isAnchor || idx === n) {
      const gapStart = prevAnchor + 1;
      const gapEnd = idx;
      if (gapEnd > gapStart) {
        const t0 = prevAnchor >= 0 ? words[prevAnchor].endSec : 0;
        const t1 = idx < n ? words[idx].startSec : totalDurationSec;
        const span = Math.max(0.05, t1 - t0);
        const count = gapEnd - gapStart;
        for (let k = 0; k < count; k++) {
          const s = t0 + (span * k) / count;
          const e = t0 + (span * (k + 1)) / count;
          words[gapStart + k].startSec = Number(s.toFixed(3));
          words[gapStart + k].endSec = Number(e.toFixed(3));
        }
      }
      prevAnchor = idx;
    }
  }

  const totalFrames = Math.max(1, Math.round(totalDurationSec * fps));
  const finalWords = words.map((w) => {
    const sf = Math.max(0, Math.min(totalFrames - 1, Math.round(w.startSec * fps)));
    const ef = Math.max(sf + 1, Math.min(totalFrames, Math.round(w.endSec * fps)));
    return {
      text: w.text,
      startFrame: sf,
      endFrame: ef,
      matched: w.matched,
    };
  });

  return { score, words: finalWords };
}
