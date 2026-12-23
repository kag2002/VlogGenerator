import fs from 'node:fs';
import path from 'node:path';
import { getProjectDir } from '../utils/paths.js';

export function normalizeHashtags(input) {
  const tokens = Array.isArray(input)
    ? input.flatMap((x) => String(x || '').split(/[\s,;]+/))
    : String(input || '').split(/[\s,;]+/);
  const seen = new Set();
  const result = [];
  for (const raw of tokens) {
    const cleaned = raw
      .trim()
      .replace(/^[.,;:!?()[\]"'«»]+|[.,;:!?()[\]"'«»]+$/g, '')
      .replace(/^#+/, '');
    if (!cleaned) continue;
    const tag = `#${cleaned}`;
    const lower = tag.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    result.push(tag);
  }
  return result;
}

/**
 * Parse a raw Vietnamese/English challenge announcement from BTC into structured fields.
 */
export function parseChallengeBrief(rawText = '') {
  const text = String(rawText || '').trim();
  if (!text) {
    return {
      title: '',
      deadline: '',
      format: '',
      requiredHashtags: [],
      mandatoryComment: '',
      objectives: [],
      angles: [],
      resourceLinks: [],
      sideReminders: [],
    };
  }

  // Title: look for [Mini Challenge: "..."] or Mini Challenge : "..." or heading fallback
  let title = '';
  const titleMatch =
    text.match(/(?:Mini\s*Challenge|Challenge)[^"\n]*["“]([^"”]+)["”]/i) ||
    text.match(/\[(?:Mini\s*Challenge|Challenge)\s*:\s*([^\]]+)\]/i) ||
    text.match(/(?:Mini\s*Challenge|Challenge)\s*:\s*([^\n]+)/i);
  if (titleMatch) {
    title = titleMatch[1].trim().replace(/^["“]|["”]$/g, '');
  } else {
    const firstLine = text.split('\n').map((l) => l.trim()).find(Boolean) || '';
    title = firstLine
      .replace(/^#+\s*/, '')
      .replace(/^\[|\]$/g, '')
      .replace(/^["“*]+|["”*]+$/g, '')
      .trim()
      .slice(0, 120);
  }

  // Deadline: e.g. "23:59 ngày 16/12/2026", "23:59 - 16/12/2026", "16-12-2026"
  let deadline = '';
  const dlMatch = text.match(/Deadline\s*:\s*([^\n]+?)(?=\s+-\s*(?:Hình thức|Format|Hashtag|Comment)|$|\n)/i);
  if (dlMatch) {
    deadline = dlMatch[1].trim();
  } else {
    const dateMatch = text.match(/(\d{1,2}[:h]\d{2}\s*(?:-\s*)?(?:ngày\s*)?\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?|\d{1,2}[/-]\d{1,2}[/-]\d{2,4})/i);
    if (dateMatch) deadline = dateMatch[1].trim();
  }

  // Format: supports ranges like "Video 1-3 phút"
  let format = '';
  const fmtMatch = text.match(/(?:Hình thức|Format)\s*:\s*([^\n]+?)(?=\s+-\s*(?:Hashtag|Comment|Deadline|Mục tiêu)|$|\n)/i);
  if (fmtMatch) format = fmtMatch[1].trim();

  // Hashtags: extract unique #Tag (case-insensitive dedup)
  const hashtagSeen = new Set();
  const requiredHashtags = [];
  const hashRe = /#([A-Za-z0-9_\u00C0-\u024F\u1E00-\u1EFF]+)/g;
  let hm;
  while ((hm = hashRe.exec(text)) !== null) {
    const tag = '#' + hm[1];
    const lower = tag.toLowerCase();
    if (!hashtagSeen.has(lower)) {
      hashtagSeen.add(lower);
      requiredHashtags.push(tag);
    }
  }

  // Mandatory comment / CTA
  let mandatoryComment = '';
  const cmtMatch = text.match(/(?:Comment(?:\s*CTA)?|Bình luận(?:\s*bắt buộc)?|CTA)\s*:\s*([^\n]+?)(?=\s*(?:\d+\.\s*Mục tiêu|Mục tiêu|Gợi ý)|$|\n)/i);
  if (cmtMatch) mandatoryComment = cmtMatch[1].trim();

  // Resource links (SharePoint, Drive, Docs, Facebook, etc., excluding facebook hashtag redirect links)
  const resourceLinks = [];
  const seenUrls = new Set();
  const urlRe = /(?:([A-Za-zÀ-ỹ0-9\s]{3,40}?)\s*:\s*)?(https?:\/\/[^\s)\]]+)/g;
  let um;
  while ((um = urlRe.exec(text)) !== null) {
    const url = um[2].replace(/[.,;]+$/, '');
    if (url.includes('facebook.com/hashtag/')) continue;
    if (seenUrls.has(url)) continue;
    seenUrls.add(url);
    const label = (um[1] || '').trim().replace(/^[-•*\s]+/, '') || (url.includes('sharepoint') ? 'Tài liệu SharePoint BTC' : 'Link tham khảo');
    resourceLinks.push({ label, url });
  }

  // Objectives (single line or multiline bullets)
  const objectives = [];
  const objBlock = text.match(/Mục tiêu\s*[:\n]\s*([\s\S]*?)(?=\n\s*(?:\d+\.\s*)?(?:Gợi ý|Yêu cầu|Cách|Khi hoàn thành|Lưu ý)|(?:\s*\d+\.\s*Gợi ý)|$)/i);
  if (objBlock) {
    const rawLines = objBlock[1]
      .split('\n')
      .map((l) => l.trim().replace(/^(?:[-•*]|\d+[.)])\s+/, '').trim())
      .filter(Boolean);
    for (const line of rawLines) {
      if (line.length >= 4) objectives.push(line);
    }
  }

  // Storytelling angles (supports '-', '•', '*', '1.' bullets or inline ' - ')
  const angles = [];
  const anglesBlock = text.match(/(?:Gợi ý cách truyền tải|Gợi ý góc kể|Gợi ý nội dung)\s*[:\n]?([\s\S]*?)(?=Các gợi ý phía trên|Khi hoàn thành|\n\s*Lưu ý|\n\s*Ngoài ra|$)/i);
  if (anglesBlock) {
    const block = anglesBlock[1].trim();
    const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
    const bulletLines = lines.filter((l) => /^(?:[-•*]|\d+[.)])\s+/.test(l));
    if (bulletLines.length > 0) {
      for (const l of lines) {
        const cleaned = l.replace(/^(?:[-•*]|\d+[.)])\s+/, '').trim();
        if (cleaned.length >= 6) angles.push(cleaned);
      }
    } else {
      const parts = block.split(/\s*-\s+/).map((s) => s.trim()).filter(Boolean);
      for (const p of parts) {
        if (p.length >= 6) angles.push(p);
      }
    }
  }

  // Side reminders (multiple "Ngoài ra," or "Lưu ý:" lines)
  const sideReminders = [];
  const remRe = /(?:Ngoài ra,|Lưu ý\s*:)\s*([^\n]+)/gi;
  let rm;
  let remIdx = 1;
  while ((rm = remRe.exec(text)) !== null) {
    const remText = rm[1].trim();
    if (remText) {
      sideReminders.push({ id: `rem-${remIdx++}`, text: remText, done: false });
    }
  }

  return {
    title,
    deadline,
    format,
    requiredHashtags,
    mandatoryComment,
    objectives,
    angles,
    resourceLinks,
    sideReminders,
  };
}

export function clampChallengeEvaluation(ev = {}, current = {}) {
  const numNonNeg = (v, fb = 0) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return fb;
    return Math.max(0, Math.round(n));
  };
  const clampScore = (v, fb = 0) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return fb;
    return Math.min(10, Math.max(0, Number(n.toFixed(1))));
  };
  const curScores = current.scores || {};
  const nextScores = ev.scores || {};
  return {
    views: numNonNeg(ev.views ?? current.views, 0),
    reactions: numNonNeg(ev.reactions ?? current.reactions, 0),
    comments: numNonNeg(ev.comments ?? current.comments, 0),
    shares: numNonNeg(ev.shares ?? current.shares, 0),
    scores: {
      objective: clampScore(nextScores.objective ?? curScores.objective, 0),
      compliance: clampScore(nextScores.compliance ?? curScores.compliance, 0),
      quality: clampScore(nextScores.quality ?? curScores.quality, 0),
      creativity: clampScore(nextScores.creativity ?? curScores.creativity, 0),
    },
    lessons: typeof ev.lessons === 'string' ? ev.lessons : (current.lessons || ''),
  };
}

export function createDefaultChallenge(rawBrief = '') {
  const parsed = parseChallengeBrief(rawBrief);
  return {
    version: 1,
    rawBrief: String(rawBrief || ''),
    parsed,
    status: 'in_progress', // 'in_progress' | 'ready' | 'submitted'
    manualChecks: {
      commentPosted: false,
    },
    submissions: [],
    evaluation: {
      views: 0,
      reactions: 0,
      comments: 0,
      shares: 0,
      scores: {
        objective: 0,
        compliance: 0,
        quality: 0,
        creativity: 0,
      },
      lessons: '',
    },
    updatedAt: new Date().toISOString(),
  };
}

export function getChallengePath(projectId) {
  return path.join(getProjectDir(projectId), 'challenge.json');
}

export function readChallenge(projectId) {
  const p = getChallengePath(projectId);
  if (!fs.existsSync(p)) return null;
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return null;
  }
}

export function writeChallenge(projectId, challenge) {
  const p = getChallengePath(projectId);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const next = { ...challenge, updatedAt: new Date().toISOString() };
  fs.writeFileSync(p, JSON.stringify(next, null, 2) + '\n', 'utf8');
  return next;
}

export function recomputeChallengeStatus(challenge, { hasRender = false } = {}) {
  const submissions = Array.isArray(challenge?.submissions) ? challenge.submissions : [];
  if (submissions.some((s) => s.submittedToBtc)) {
    return 'submitted';
  }
  if (challenge?.status === 'submitted') {
    return hasRender ? 'ready' : 'in_progress';
  }
  return challenge?.status || (hasRender ? 'ready' : 'in_progress');
}

/**
 * Compute automatic compliance checklist from challenge.json + project artifacts.
 */
export function evaluateChallengeCompliance({ challenge, hasRender, publish }) {
  if (!challenge) return [];
  const parsed = challenge.parsed || {};
  const requiredTags = parsed.requiredHashtags || [];
  const pubTags = new Set((publish?.hashtags || []).map((t) => String(t).toLowerCase()));
  const missingTags = requiredTags.filter((t) => !pubTags.has(t.toLowerCase()));
  const submissions = challenge.submissions || [];
  const hasSubmittedToBtc = submissions.some((s) => s.submittedToBtc);
  const commentPosted = Boolean(challenge.manualChecks?.commentPosted);

  const items = [
    {
      id: 'mp4',
      label: 'Video thành phẩm (MP4) đã render xong',
      ok: Boolean(hasRender),
      actionTab: 'deliver',
    },
  ];
  if (requiredTags.length > 0) {
    items.push({
      id: 'hashtags',
      label: `Đủ ${requiredTags.length}/${requiredTags.length} hashtag bắt buộc (${requiredTags.join(' ')})`,
      ok: missingTags.length === 0,
      detail: missingTags.length ? `Còn thiếu: ${missingTags.join(', ')}` : 'Đầy đủ',
      actionTab: 'publish',
    });
  }
  if (parsed.mandatoryComment) {
    items.push({
      id: 'comment-cta',
      label: 'Đã bình luận CTA bắt buộc của BTC dưới bài đăng',
      ok: commentPosted,
      detail: commentPosted ? 'Đã xác nhận đã bình luận CTA' : 'Chưa xác nhận đã bình luận CTA',
      actionTab: 'challenge',
      checkKey: 'commentPosted',
    });
  }
  items.push({
    id: 'posted',
    label: 'Đã lưu ít nhất 1 link sản phẩm đã đăng',
    ok: submissions.length > 0,
    detail: submissions.length ? `${submissions.length} link đã lưu` : 'Chưa có link',
    actionTab: 'challenge',
  });
  items.push({
    id: 'btc-submit',
    label: 'Đã chia sẻ link sản phẩm dưới bài post BTC',
    ok: hasSubmittedToBtc,
    detail: hasSubmittedToBtc ? 'Đã nộp cho BTC' : 'Chưa đánh dấu nộp',
    actionTab: 'challenge',
  });
  return items;
}
