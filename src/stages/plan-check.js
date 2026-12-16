import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { getChromePath, getProjectDir } from '../utils/paths.js';

export function validatePlan({ mediaIndex, cues, shotsPlan, pronounce = {} }) {
  const errors = [];
  const warnings = [];

  const mediaMap = new Map(mediaIndex.media.map((m) => [m.id, m]));
  const segMap = new Map();
  for (const ev of mediaIndex.events) {
    for (const seg of ev.segments) {
      segMap.set(seg.id, { ...seg, eventId: ev.id, eventTitle: ev.title });
    }
  }

  if (!Array.isArray(cues) || cues.length === 0) {
    errors.push('cues.json rỗng hoặc không phải mảng.');
    return { ok: false, errors, warnings };
  }

  const segUsage = new Map();
  const cueShotsMap = shotsPlan?.cues || {};

  for (const cue of cues) {
    const cueKey = String(cue.n);
    const isSilent = Boolean(cue.silent);
    const text = String(cue.text || '').trim();

    if (!isSilent) {
      if (!text) {
        errors.push(`Cue ${cue.n}: thiếu text lời đọc.`);
      } else {
        // Check digits outside bracket tags like [nghỉ 1.5s]
        const textNoTags = text.replace(/\[[^\]]+\]/g, '');
        if (/\d/.test(textNoTags)) {
          errors.push(`Cue ${cue.n}: lời đọc còn chứa chữ số ("${textNoTags.match(/\d+[^\s]*/)?.[0]}"). Hãy viết bằng chữ.`);
        }
        const wordCount = textNoTags.trim().split(/\s+/).filter(Boolean).length;
        if (wordCount > 35) {
          warnings.push(`Cue ${cue.n}: câu khá dài (${wordCount} từ, khuyên 8-25 từ).`);
        }
      }
    }

    const planned = cueShotsMap[cueKey];
    if (!Array.isArray(planned) || planned.length === 0) {
      errors.push(`Cue ${cue.n}: chưa có shot nào trong shots.plan.json.`);
      continue;
    }

    let totalAvailableSec = 0;
    for (const shot of planned) {
      const seg = segMap.get(shot.segment);
      if (!seg) {
        errors.push(`Cue ${cue.n}: segment "${shot.segment}" không tồn tại trong media-index.json.`);
        continue;
      }
      const media = mediaMap.get(seg.media);
      if (!media) {
        errors.push(`Cue ${cue.n}: media "${seg.media}" của segment "${shot.segment}" không tồn tại.`);
        continue;
      }

      // Track duplicate segment usage
      const count = (segUsage.get(shot.segment) || 0) + 1;
      segUsage.set(shot.segment, count);
      if (count > 1 && !shot.repeatReason) {
        errors.push(`Cue ${cue.n}: segment "${shot.segment}" bị lặp lần ${count} mà không ghi "repeatReason".`);
      }

      if (shot.audio === 'nat' || (isSilent && cue.audio === 'nat')) {
        if (media.type !== 'video' || !media.hasAudio) {
          errors.push(`Cue ${cue.n}: yêu cầu audio "nat" nhưng segment "${shot.segment}" (${media.path}) không có âm thanh gốc.`);
        }
      }

      const segDur = media.type === 'image' ? 5.0 : Math.max(0.1, (seg.out || media.duration || 3) - (seg.in || 0));
      totalAvailableSec += segDur;
    }

    const expectedSec = Number(cue.seconds || 0);
    if (expectedSec > 0 && totalAvailableSec + 0.05 < expectedSec) {
      errors.push(
        `Cue ${cue.n}: tổng thời lượng shot dự kiến (${totalAvailableSec.toFixed(1)}s) ngắn hơn thời lượng cue (${expectedSec.toFixed(1)}s).`
      );
    }
  }

  // Check pronounce dict is plain string->string map
  if (pronounce && typeof pronounce === 'object') {
    for (const [k, v] of Object.entries(pronounce)) {
      if (typeof v !== 'string' || !v.trim()) {
        errors.push(`pronounce.json: mục "${k}" có giá trị phiên âm không hợp lệ.`);
      }
    }
  }

  return { ok: errors.length === 0, errors, warnings };
}

export async function renderPlanContactSheets(id, { mediaIndex, ingestData, cues, shotsPlan }) {
  const projectDir = getProjectDir(id);
  const outDir = path.join(projectDir, 'qa', 'plan');
  fs.mkdirSync(outDir, { recursive: true });

  const chromePath = getChromePath();
  if (!chromePath) return [];

  const ingestById = new Map((ingestData?.media || []).map((m) => [m.id, m]));
  const segMap = new Map();
  for (const ev of mediaIndex.events) {
    for (const seg of ev.segments) {
      segMap.set(seg.id, seg);
    }
  }

  const perSheet = 6;
  const sheets = [];
  const browser = await chromium.launch({ executablePath: chromePath, headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1600, height: 1120 } });
    for (let i = 0; i < cues.length; i += perSheet) {
      const slice = cues.slice(i, i + perSheet);
      const sheetNum = String(Math.floor(i / perSheet) + 1).padStart(2, '0');
      const rowsHtml = slice.map((cue) => {
        const shots = shotsPlan.cues[String(cue.n)] || [];
        const thumbs = shots.slice(0, 6).map((sh) => {
          const seg = segMap.get(sh.segment);
          const ing = seg ? ingestById.get(seg.media) : null;
          const b64 = ing?.thumbPath && fs.existsSync(ing.thumbPath)
            ? `data:image/jpeg;base64,${fs.readFileSync(ing.thumbPath).toString('base64')}`
            : '';
          return `<div class="shot">
            ${b64 ? `<img src="${b64}" />` : '<div class="ph">N/A</div>'}
            <div class="shot-cap">${sh.segment} · ${sh.role} · ${sh.audio}</div>
          </div>`;
        }).join('');
        const textHtml = cue.silent
          ? `<em>[Âm thanh gốc / Im lặng · ${cue.seconds}s] ${cue.note || ''}</em>`
          : cue.text;
        return `<div class="row">
          <div class="info">
            <div class="cid">Cue ${cue.n} · ${cue.section || ''} · ~${cue.seconds}s</div>
            <div class="ctext">${textHtml}</div>
          </div>
          <div class="shots">${thumbs}${shots.length > 6 ? `<div class="more">+${shots.length - 6}</div>` : ''}</div>
        </div>`;
      }).join('');

      await page.setContent(`<!doctype html><html><head><meta charset="utf-8"><style>
        * { box-sizing: border-box; margin: 0; padding: 0; }
        body { background: #0f172a; color: #f8fafc; font-family: -apple-system, BlinkMacSystemFont, sans-serif; padding: 20px; }
        h1 { font-size: 20px; margin-bottom: 12px; color: #facc15; }
        .row { display: flex; gap: 14px; background: #1e293b; border: 1px solid #334155; border-radius: 8px; padding: 10px 12px; margin-bottom: 10px; align-items: center; }
        .info { width: 420px; flex-shrink: 0; }
        .cid { font-size: 12px; font-weight: 700; color: #38bdf8; margin-bottom: 4px; }
        .ctext { font-size: 14px; line-height: 1.4; color: #f1f5f9; }
        .shots { display: flex; gap: 8px; overflow: hidden; align-items: center; }
        .shot { width: 155px; background: #020617; border-radius: 6px; overflow: hidden; border: 1px solid #334155; }
        .shot img { width: 100%; height: 96px; object-fit: cover; display: block; }
        .ph { width: 100%; height: 96px; display: flex; align-items: center; justify-content: center; color: #64748b; }
        .shot-cap { font-size: 10px; padding: 4px 6px; color: #cbd5e1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .more { font-size: 14px; font-weight: 700; color: #facc15; padding: 0 8px; }
      </style></head><body>
        <h1>Shot Plan Contact Sheet #${sheetNum} (Cue ${slice[0].n}-${slice[slice.length - 1].n} / ${cues.length})</h1>
        ${rowsHtml}
      </body></html>`);

      const outPath = path.join(outDir, `contact-${sheetNum}.jpg`);
      await page.screenshot({ path: outPath, type: 'jpeg', quality: 85 });
      sheets.push(outPath);
    }
  } finally {
    await browser.close();
  }
  return sheets;
}
