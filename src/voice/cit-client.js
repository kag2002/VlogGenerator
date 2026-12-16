import { getCitBaseUrl, getCitHeaders } from '../utils/paths.js';

export const EMOTION_TAGS = new Set(['cười', 'thở dài', 'hắng giọng']);

export function applyPronunciation(text, pronounceDict = {}) {
  const entries = Object.entries(pronounceDict || {})
    .filter(([k]) => Boolean(k))
    .sort((a, b) => b[0].length - a[0].length);
  if (entries.length === 0) return String(text || '');

  // Single-pass replacement so already-replaced Vietnamese phonetics are never re-replaced.
  // All-uppercase acronyms (e.g. "AI", "AITC", "VAIC") match case-sensitively so Vietnamese
  // words like "ai" ("who") are NEVER mis-replaced as "ây ai".
  const exactMap = new Map();
  const ciMap = new Map();
  const patternParts = [];

  for (const [term, phonetic] of entries) {
    const isStrictCase = /^[A-Z0-9]{2,}$/.test(term) || term.includes('AI');
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (isStrictCase) {
      exactMap.set(term, phonetic);
      patternParts.push(escaped);
    } else {
      ciMap.set(term.toLowerCase(), phonetic);
      // Generate case-insensitive char class only for ASCII letters so single regex stays 'gu'
      const ciPattern = escaped.replace(/[A-Za-z]/g, (ch) => `[${ch.toLowerCase()}${ch.toUpperCase()}]`);
      patternParts.push(ciPattern);
    }
  }

  const re = new RegExp(`(?<![\\p{L}\\p{N}_])(?:${patternParts.join('|')})(?![\\p{L}\\p{N}_])`, 'gu');
  return String(text || '').replace(re, (match) => {
    if (exactMap.has(match)) return exactMap.get(match);
    const lower = match.toLowerCase();
    if (ciMap.has(lower)) return ciMap.get(lower);
    return match;
  });
}

export function stripVoiceTags(text) {
  return String(text || '')
    .replace(/\[(?:cười|thở dài|hắng giọng|nghỉ\s+\d+(?:\.\d+)?s?)\]/giu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function validateVoiceTags(text, { supportsEmotions = false } = {}) {
  const errors = [];
  const matches = [...String(text || '').matchAll(/\[([^\]]+)\]/g)];
  for (const m of matches) {
    const raw = m[1].trim().toLowerCase();
    const pauseMatch = raw.match(/^nghỉ\s+(\d+(?:\.\d+)?)s?$/);
    if (pauseMatch) {
      const sec = parseFloat(pauseMatch[1]);
      if (Number.isNaN(sec) || sec <= 0 || sec > 10) {
        errors.push(`Thẻ nghỉ không hợp lệ "[${m[1]}]" (phải > 0 và <= 10s).`);
      }
      continue;
    }
    if (EMOTION_TAGS.has(raw)) {
      if (!supportsEmotions) {
        errors.push(`Model CIT hiện tại không hỗ trợ thẻ cảm xúc "[${m[1]}]" (supports_emotions=false).`);
      }
      continue;
    }
    errors.push(`Thẻ không hợp lệ trong lời đọc: "[${m[1]}]".`);
  }
  return errors;
}

export async function citHealth(baseUrl = getCitBaseUrl()) {
  const res = await fetch(`${baseUrl}/health`, {
    headers: getCitHeaders(),
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) {
    throw new Error(`CIT /health trả HTTP ${res.status}`);
  }
  const data = await res.json();
  const langs = Array.isArray(data.languages) ? data.languages : [];
  const supportsVi = langs.length === 0 || langs.some((l) => String(l).toLowerCase().startsWith('vi'));
  return {
    ok: data.status === 'ok',
    status: data.status,
    engine: data.engine || 'unknown',
    sampleRate: Number(data.sample_rate || 24000),
    languages: langs,
    supportsVi,
    supportsEmotions: Boolean(data.supports_emotions),
    raw: data,
  };
}

export async function citVoices(baseUrl = getCitBaseUrl()) {
  const res = await fetch(`${baseUrl}/voices`, {
    headers: getCitHeaders(),
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) {
    throw new Error(`CIT /voices trả HTTP ${res.status}`);
  }
  const data = await res.json();
  if (Array.isArray(data)) return data;
  if (Array.isArray(data.voices)) return data.voices;
  return [];
}

export function extractVoiceIds(voices) {
  return voices.map((v) => (typeof v === 'string' ? v : v.voice_id || v.id || v.name)).filter(Boolean);
}

async function waitForHealthOk(baseUrl, maxWaitMs = 60000) {
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    try {
      const h = await citHealth(baseUrl);
      if (h.ok) return h;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  throw new Error(`CIT không sẵn sàng sau ${maxWaitMs / 1000}s chờ 503.`);
}

export async function citGenerate({
  baseUrl = getCitBaseUrl(),
  text,
  voiceId,
  speed = 1.0,
  pitch = null,
  temperature = 0.7,
  seed = 42,
  language = 'vi',
  timeoutMs = 180000,
  maxRetries503 = 3,
}) {
  const body = {
    text,
    voice_id: voiceId,
    speed,
    temperature,
    seed,
    format: 'wav',
    use_pronunciation_dict: false,
    language,
  };
  if (pitch) body.pitch = pitch;

  for (let attempt = 0; attempt <= maxRetries503; attempt++) {
    const res = await fetch(`${baseUrl}/api/tts/generate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...getCitHeaders(),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (res.status === 503 && attempt < maxRetries503) {
      await waitForHealthOk(baseUrl);
      continue;
    }

    if (res.status === 400) {
      const errText = await res.text().catch(() => '');
      let available = [];
      try {
        available = extractVoiceIds(await citVoices(baseUrl));
      } catch {
        // ignore
      }
      throw new Error(
        `CIT từ chối request (400) với voice_id="${voiceId}": ${errText}. Danh sách /voices hợp lệ: ${available.join(', ') || '(không đọc được)'}`
      );
    }

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`CIT /api/tts/generate lỗi HTTP ${res.status}: ${errText}`);
    }

    const buf = Buffer.from(await res.arrayBuffer());
    return {
      wavBuffer: buf,
      durationSeconds: Number(res.headers.get('x-duration-seconds') || 0) || null,
      sampleRate: Number(res.headers.get('x-sample-rate') || 0) || null,
      aiGenerated: res.headers.get('x-ai-generated') === 'true',
    };
  }
  throw new Error('CIT /api/tts/generate thất bại sau khi thử lại 503.');
}
