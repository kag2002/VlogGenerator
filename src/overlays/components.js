function escHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function wrapCaptionLines(text, maxChars = 42, maxLines = 2) {
  const words = String(text || '').trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const lines = [];
  let cur = '';
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (next.length <= maxChars || !cur) {
      cur = next;
    } else {
      lines.push(cur);
      cur = w;
    }
  }
  if (cur) lines.push(cur);
  if (lines.length <= maxLines) return lines;
  // Rebalance into maxLines if possible
  return lines.slice(0, maxLines);
}

export function splitTextIntoCaptionChunks(text, maxCharsPerLine = 42, maxLines = 2) {
  const words = String(text || '').trim().split(/\s+/).filter(Boolean);
  const maxTotal = maxCharsPerLine * maxLines;
  const chunks = [];
  let i = 0;
  while (i < words.length) {
    const chunkWords = [];
    let lastPunctIdx = -1;
    while (i < words.length) {
      const candidate = [...chunkWords, words[i]].join(' ');
      const lines = wrapCaptionLines(candidate, maxCharsPerLine, maxLines + 1);
      if (lines.length <= maxLines && lines.every((l) => l.length <= maxCharsPerLine)) {
        chunkWords.push(words[i]);
        if (/[,:;.!?]$/.test(words[i]) && candidate.length >= maxTotal * 0.42) {
          lastPunctIdx = chunkWords.length;
        }
        i++;
      } else if (chunkWords.length === 0) {
        chunkWords.push(words[i]);
        i++;
        break;
      } else {
        // Prefer breaking at last natural clause punctuation if available
        if (lastPunctIdx > 0 && lastPunctIdx < chunkWords.length) {
          const rewind = chunkWords.length - lastPunctIdx;
          chunkWords.splice(lastPunctIdx);
          i -= rewind;
        }
        break;
      }
    }
    chunks.push(chunkWords);
  }
  return chunks;
}

function highlightCaptionHtml(line, highlight, theme) {
  const safe = escHtml(line);
  if (!highlight || !highlight.word) return safe;
  const colorMap = {
    yellow: theme.colors.accentYellow,
    cyan: theme.colors.accentCyan,
    pink: theme.colors.accentPink,
  };
  const color = colorMap[highlight.color] || theme.colors.accentYellow;
  const escapedWord = escHtml(highlight.word).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const strictCase = /^[A-Z0-9]{2,}$/.test(highlight.word) || highlight.word.includes('AI');
  const flags = strictCase ? 'gu' : 'giu';
  const re = new RegExp(`(?<![\\p{L}\\p{N}_])(${escapedWord})(?![\\p{L}\\p{N}_])`, flags);
  return safe.replace(re, `<span style="color:${color}">$1</span>`);
}

function renderMiniMapSvg(points, theme) {
  if (!Array.isArray(points) || points.length === 0) return '';
  const lats = points.map((p) => p[0]);
  const lons = points.map((p) => p[1]);
  const minLat = Math.min(...lats);
  const maxLat = Math.max(...lats);
  const minLon = Math.min(...lons);
  const maxLon = Math.max(...lons);
  const spanLat = Math.max(0.005, maxLat - minLat);
  const spanLon = Math.max(0.005, maxLon - minLon);

  const W = 220;
  const H = 140;
  const pad = 22;
  const coords = points.map(([lat, lon]) => {
    const x = pad + ((lon - minLon) / spanLon) * (W - pad * 2);
    const y = H - pad - ((lat - minLat) / spanLat) * (H - pad * 2);
    return [Number(x.toFixed(1)), Number(y.toFixed(1))];
  });
  const pathD = coords.map((c, idx) => `${idx === 0 ? 'M' : 'L'}${c[0]},${c[1]}`).join(' ');
  const last = coords[coords.length - 1];

  return `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">
    <rect x="0" y="0" width="${W}" height="${H}" rx="12" fill="${theme.colors.bgCard}" stroke="${theme.colors.borderSubtle}" stroke-width="1.5"/>
    <path d="${pathD}" fill="none" stroke="${theme.colors.mapTrack}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
    ${coords.map((c) => `<circle cx="${c[0]}" cy="${c[1]}" r="3.5" fill="${theme.colors.textSecondary}"/>`).join('')}
    <circle cx="${last[0]}" cy="${last[1]}" r="6.5" fill="${theme.colors.mapDot}" stroke="#0f172a" stroke-width="2"/>
  </svg>`;
}

/**
 * Pure deterministic overlay HTML renderer: output depends ONLY on (overlay, theme, width, height, localFrame).
 */
export function renderOverlayHtml(overlay, theme, { width = 1920, height = 1080, localFrame = 0 } = {}) {
  const isPortrait = height > width;
  const safeX = Math.round(width * theme.safeMarginRatio);
  const safeY = Math.round(height * theme.safeMarginRatio);
  const p = overlay.props || {};
  const totalDur = Math.max(1, (overlay.end || 30) - (overlay.start || 0));
  const fadeIn = Math.min(1, localFrame / 6);
  const fadeOut = Math.min(1, (totalDur - localFrame) / 6);
  const opacity = Number(Math.max(0, Math.min(1, fadeIn, fadeOut)).toFixed(3));
  const accentColor =
    p.accent === 'cyan'
      ? theme.colors.accentCyan
      : p.accent === 'pink'
        ? theme.colors.accentPink
        : theme.colors.accentYellow;

  let inner = '';

  switch (overlay.type) {
    case 'EventTitle': {
      // Minimal human editorial chapter stamp (no bulky AI-slop pill box or neon border)
      inner = `<div style="position:absolute;top:${safeY}px;left:${safeX}px;max-width:${width - safeX * 2}px;opacity:${opacity};">
        <div style="display:inline-flex;flex-direction:column;gap:4px;">
          <div style="display:inline-flex;align-items:center;gap:10px;">
            <span style="width:18px;height:2.5px;background:${accentColor};display:inline-block;border-radius:2px;box-shadow:0 2px 6px rgba(0,0,0,0.8);"></span>
            <span style="font-size:${theme.typography.titleSize}px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:${theme.colors.textPrimary};text-shadow:0 2px 10px rgba(0,0,0,0.95), 0 1px 3px rgba(0,0,0,0.95);">${escHtml(p.title)}</span>
          </div>
        </div>
      </div>`;
      break;
    }

    case 'LocationTag': {
      inner = `<div style="position:absolute;top:${safeY}px;right:${safeX}px;opacity:${opacity};">
        <div style="display:inline-flex;align-items:center;gap:10px;background:${theme.colors.bgDark};color:${theme.colors.textPrimary};padding:10px 20px;border-radius:999px;border:1px solid ${theme.colors.borderSubtle};box-shadow:0 6px 18px rgba(0,0,0,0.4);">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="${accentColor}"><path d="M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7zm0 9.5A2.5 2.5 0 1 1 12 6.5a2.5 2.5 0 0 1 0 5z"/></svg>
          <span style="font-size:${theme.typography.tagSize}px;font-weight:600;">${escHtml(p.location)}</span>
        </div>
      </div>`;
      break;
    }

    case 'DateStamp': {
      inner = `<div style="position:absolute;top:${safeY + 76}px;left:${safeX}px;opacity:${opacity};">
        <div style="display:inline-block;background:${theme.colors.bgCard};color:${theme.colors.textSecondary};padding:8px 16px;border-radius:10px;border:1px solid ${theme.colors.borderSubtle};font-size:${theme.typography.tagSize - 2}px;font-weight:600;">
          ${escHtml(p.date)}
        </div>
      </div>`;
      break;
    }

    case 'LowerThird': {
      const bottomOffset = isPortrait ? safeY + 260 : safeY + 140;
      inner = `<div style="position:absolute;bottom:${bottomOffset}px;left:${safeX}px;max-width:${width - safeX * 2}px;opacity:${opacity};">
        <div style="background:${theme.colors.bgDark};border-left:6px solid ${accentColor};padding:16px 26px;border-radius:12px;box-shadow:0 8px 24px rgba(0,0,0,0.45);">
          <div style="font-size:${theme.typography.titleSize}px;font-weight:800;color:${theme.colors.textPrimary};">${escHtml(p.title)}</div>
          ${p.subtitle ? `<div style="font-size:${theme.typography.tagSize}px;font-weight:500;color:${theme.colors.textSecondary};margin-top:4px;">${escHtml(p.subtitle)}</div>` : ''}
        </div>
      </div>`;
      break;
    }

    case 'ChapterCard': {
      inner = `<div style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;background:rgba(8,12,24,0.72);opacity:${opacity};">
        <div style="text-align:center;padding:42px 64px;border-radius:20px;background:${theme.colors.bgCard};border:2px solid ${accentColor};max-width:${width - safeX * 2}px;box-shadow:0 16px 48px rgba(0,0,0,0.6);">
          ${p.kicker ? `<div style="font-size:${theme.typography.tagSize}px;font-weight:700;color:${accentColor};text-transform:uppercase;letter-spacing:0.12em;margin-bottom:12px;">${escHtml(p.kicker)}</div>` : ''}
          <div style="font-size:${theme.typography.chapterSize}px;font-weight:800;color:${theme.colors.textPrimary};line-height:1.2;">${escHtml(p.title)}</div>
        </div>
      </div>`;
      break;
    }

    case 'Caption': {
      // Clean floating cinema/YouTube vlog subtitle: crisp bold white type + dark contour & soft shadow (no heavy AI-slop grey box)
      const lines = Array.isArray(p.lines)
        ? p.lines
        : wrapCaptionLines(p.text || '', theme.caption.maxCharsPerLine, theme.caption.maxLines);
      const fontSize = isPortrait ? theme.typography.captionSize9x16 : theme.typography.captionSize16x9;
      const bottomPx = isPortrait ? safeY + 120 : safeY + 18;
      const linesHtml = lines
        .map((line) => `<div>${highlightCaptionHtml(line, p.highlight, theme)}</div>`)
        .join('');
      inner = `<div style="position:absolute;left:${safeX}px;right:${safeX}px;bottom:${bottomPx}px;display:flex;justify-content:center;">
        <div style="color:${theme.colors.textPrimary};padding:${theme.caption.paddingY}px ${theme.caption.paddingX}px;font-size:${fontSize}px;font-weight:${theme.typography.captionWeight};line-height:1.34;letter-spacing:-0.01em;text-align:center;-webkit-text-stroke:5px rgba(8,12,22,0.88);paint-order:stroke fill;text-shadow:0 4px 14px rgba(0,0,0,0.92), 0 1px 4px rgba(0,0,0,0.95);max-width:100%;">
          ${linesHtml}
        </div>
      </div>`;
      break;
    }

    case 'MiniMap': {
      const svg = renderMiniMapSvg(p.points || [], theme);
      inner = `<div style="position:absolute;top:${safeY + 70}px;right:${safeX}px;opacity:${opacity};">
        ${svg}
        ${p.label ? `<div style="text-align:center;margin-top:6px;font-size:20px;font-weight:700;color:${theme.colors.textPrimary};background:${theme.colors.bgDark};padding:4px 10px;border-radius:8px;">${escHtml(p.label)}</div>` : ''}
      </div>`;
      break;
    }

    case 'EndCard': {
      inner = `<div style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;background:rgba(8,12,24,0.82);opacity:${opacity};">
        <div style="text-align:center;padding:48px 72px;border-radius:24px;background:${theme.colors.bgCard};border:2px solid ${accentColor};max-width:${width - safeX * 2}px;box-shadow:0 20px 60px rgba(0,0,0,0.65);">
          <div style="font-size:${theme.typography.endTitleSize}px;font-weight:800;color:${theme.colors.textPrimary};line-height:1.25;">${escHtml(p.title || 'Cảm ơn mọi người đã theo dõi!')}</div>
          ${p.subtitle ? `<div style="font-size:${theme.typography.endSubSize}px;font-weight:600;color:${accentColor};margin-top:18px;">${escHtml(p.subtitle)}</div>` : ''}
        </div>
      </div>`;
      break;
    }

    default:
      inner = '';
  }

  const fontLink = theme.googleFontCss
    ? `<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link href="${theme.googleFontCss}" rel="stylesheet">`
    : '';

  return `<!doctype html><html><head><meta charset="utf-8">${fontLink}<style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { width: ${width}px; height: ${height}px; background: transparent; font-family: ${theme.fontFamily}; overflow: hidden; -webkit-font-smoothing: antialiased; text-rendering: optimizeLegibility; }
  </style></head><body>${inner}</body></html>`;
}
