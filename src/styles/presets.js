import fs from 'node:fs';
import path from 'node:path';
import { VLOG_DIR } from '../utils/paths.js';

export const DEFAULT_STYLE_ID = 'vlog-vui-ve';

export const PROSODY_PRESETS = {
  natural: { id: 'natural', label: 'Tự nhiên (natural)', speedMul: 1.0, pitch: '+1Hz' },
  upbeat: { id: 'upbeat', label: 'Vui tươi (upbeat)', speedMul: 1.04, pitch: '+4Hz' },
  warm: { id: 'warm', label: 'Ấm áp (warm)', speedMul: 0.92, pitch: '-3Hz' },
  excited: { id: 'excited', label: 'Hào hứng (excited)', speedMul: 1.05, pitch: '+5Hz' },
  reflective: { id: 'reflective', label: 'Trầm lắng (reflective)', speedMul: 0.94, pitch: '-2Hz' },
  energetic: { id: 'energetic', label: 'Năng lượng (energetic)', speedMul: 1.05, pitch: '+5Hz' },
  punchline: { id: 'punchline', label: 'Nhấn câu đắt (punchline)', speedMul: 1.01, pitch: '+6Hz' },
  deadpan: { id: 'deadpan', label: 'Tỉnh bơ (deadpan)', speedMul: 0.96, pitch: '-2Hz' },
  shocked: { id: 'shocked', label: 'Bất ngờ (shocked)', speedMul: 1.04, pitch: '+7Hz' },
  proud: { id: 'proud', label: 'Tự hào (proud)', speedMul: 1.02, pitch: '+5Hz' },
};

export function listProsodyPresets() {
  return Object.values(PROSODY_PRESETS);
}

export const STYLE_PRESETS = [
  {
    id: 'vlog-vui-ve',
    name: 'Vlog vui vẻ · Đời thường',
    badge: 'Mặc định',
    tagline: 'Gần gũi, dí dỏm, nhịp tươi sáng giống phong cách vlog đã duyệt',
    description:
      'Lời kể tự nhiên như đang tâm sự với bạn bè, câu ngắn có nhịp nghỉ, xen kẽ âm thanh gốc (cười nói, nhạc cụ, không khí thật) và nhạc nền upbeat nhẹ nhàng.',
    preview: {
      bg: '#16253b',
      surface: '#1f3352',
      accent: '#fef08a',
      secondary: '#7dd3fc',
      captionSample: 'Hôm nay tụi mình có một buổi cực kỳ vui...',
      chapterSample: 'CHƯƠNG 1 · BẮT ĐẦU HÀNH TRÌNH',
    },
    scriptGuidance: {
      tone: 'Vui vẻ, trẻ trung, gần gũi, pha chút hóm hỉnh tự nhiên; không văn mẫu, không hô hào sáo rỗng.',
      pacing: 'Câu ngắn 10-18 từ, có khoảng nghỉ tự nhiên, giữ lại các đoạn âm thanh gốc (nat) đắt giá.',
      hook: 'Mở đầu bằng một khoảnh khắc thật giàu năng lượng hoặc câu dẫn tò mò nhẹ nhàng trong 5 giây đầu.',
      prosodyDefault: 'upbeat',
      allowedProsodies: ['natural', 'upbeat', 'warm', 'excited', 'reflective'],
    },
    bgm: {
      mood: 'upbeat',
      volumeDb: -20,
      duckDb: -10,
      muteOnNat: true,
    },
    themeOverrides: {
      name: 'vlog-vui-ve',
      colors: {
        accentYellow: '#fef08a',
        accentCyan: '#bae6fd',
        accentPink: '#fbcfe8',
        mapTrack: '#7dd3fc',
        mapDot: '#fef08a',
      },
      typography: {
        captionWeight: 800,
        chapterSize: 56,
      },
    },
  },
  {
    id: 'story-cam-xuc',
    name: 'Kể chuyện · Kỷ niệm & Hành trình',
    badge: 'Cinematic',
    tagline: 'Sâu lắng, ấm áp, giàu cảm xúc và tôn trọng khoảng lặng',
    description:
      'Phù hợp cho vlog tổng kết hành trình, kỷ niệm nhóm, sự kiện ý nghĩa. Nhịp cắt êm, ưu tiên để người xem cảm nhận hình ảnh và âm thanh thật.',
    preview: {
      bg: '#1c1917',
      surface: '#292524',
      accent: '#fde68a',
      secondary: '#fbcfe8',
      captionSample: 'Có những khoảnh khắc nhìn lại vẫn thấy ấm lòng...',
      chapterSample: 'CHƯƠNG 2 · NHỮNG NGÀY ĐÁNG NHỚ',
    },
    scriptGuidance: {
      tone: 'Chân thành, ấm áp, sâu lắng, kể theo mạch cảm xúc tăng dần; tránh khoa trương.',
      pacing: 'Nhịp vừa phải, chừa khoảng thở 0.5-1s giữa các đoạn chuyển ý, ưu tiên đoạn nat giàu cảm xúc.',
      hook: 'Mở đầu bằng một hình ảnh biểu tượng và một câu tự sự ngắn gọn gợi bối cảnh.',
      prosodyDefault: 'warm',
      allowedProsodies: ['warm', 'reflective', 'natural'],
    },
    bgm: {
      mood: 'warm-acoustic',
      volumeDb: -22,
      duckDb: -12,
      muteOnNat: true,
    },
    themeOverrides: {
      name: 'story-cam-xuc',
      colors: {
        bgDark: 'rgba(20, 16, 14, 0.58)',
        bgCard: 'rgba(28, 25, 23, 0.84)',
        accentYellow: '#fde68a',
        accentCyan: '#fed7aa',
        accentPink: '#fbcfe8',
        mapTrack: '#fde68a',
        mapDot: '#fb7185',
      },
      typography: {
        captionWeight: 700,
        chapterSize: 52,
      },
    },
  },
  {
    id: 'review-chia-se',
    name: 'Review · Chia sẻ & Kiến thức',
    badge: 'Editorial',
    tagline: 'Rõ ràng, mạch lạc, nổi bật điểm chính và góc nhìn thực tế',
    description:
      'Dành cho vlog trải nghiệm sản phẩm, review địa điểm, chia sẻ góc nhìn hoặc hướng dẫn thực tế. Bố cục gọn, nhấn mạnh từ khóa quan trọng.',
    preview: {
      bg: '#0b2a4d',
      surface: '#134d8b',
      accent: '#7dd3fc',
      secondary: '#ffffff',
      captionSample: 'Điểm đáng chú ý nhất sau 3 ngày trải nghiệm là...',
      chapterSample: 'PHẦN 1 · TRẢI NGHIỆM THỰC TẾ',
    },
    scriptGuidance: {
      tone: 'Rõ ràng, khách quan, thân thiện, có luận điểm cụ thể từ hình ảnh thực tế.',
      pacing: 'Nhịp đều, dứt khoát, chia phần rành mạch (mở vấn đề -> dẫn chứng hình ảnh -> kết luận).',
      hook: 'Nêu thẳng câu hỏi hoặc nhận định cốt lõi người xem quan tâm ngay 5 giây đầu.',
      prosodyDefault: 'natural',
      allowedProsodies: ['natural', 'upbeat', 'warm'],
    },
    bgm: {
      mood: 'clean-lofi',
      volumeDb: -23,
      duckDb: -12,
      muteOnNat: true,
    },
    themeOverrides: {
      name: 'review-chia-se',
      colors: {
        bgDark: 'rgba(11, 42, 77, 0.62)',
        bgCard: 'rgba(15, 39, 68, 0.86)',
        accentYellow: '#7dd3fc',
        accentCyan: '#bae6fd',
        accentPink: '#93c5fd',
        mapTrack: '#38bdf8',
        mapDot: '#ffffff',
      },
      typography: {
        captionWeight: 800,
        chapterSize: 50,
      },
    },
  },
  {
    id: 'travel-highlight',
    name: 'Du lịch · Highlight & Recap nhanh',
    badge: 'Năng động',
    tagline: 'Cắt nhịp nhanh, tôn vinh khung cảnh, mốc địa điểm rõ ràng',
    description:
      'Tối ưu cho video đi chơi, roadtrip, sự kiện nhiều cảnh quay đẹp. Lời thoại súc tích, đẩy mạnh nhịp hình và dấu mốc địa điểm.',
    preview: {
      bg: '#132a2e',
      surface: '#1b3b40',
      accent: '#fdba74',
      secondary: '#fef08a',
      captionSample: 'Vừa đặt chân tới nơi là nắng lên đẹp không tưởng!',
      chapterSample: 'ĐIỂM ĐẾN 01 · BÌNH MINH TRÊN BIỂN',
    },
    scriptGuidance: {
      tone: 'Hào hứng, gọn gàng, giàu hình ảnh, tập trung vào không khí và trải nghiệm từng điểm đến.',
      pacing: 'Cắt nhanh gọn 2-4 giây mỗi shot, lời dẫn ngắn để nhường không gian cho cảnh quay.',
      hook: 'Mở bằng 2-3 cú cắt nhanh đẹp nhất kèm một câu mở màn đầy năng lượng.',
      prosodyDefault: 'excited',
      allowedProsodies: ['excited', 'upbeat', 'natural'],
    },
    bgm: {
      mood: 'energetic-travel',
      volumeDb: -18,
      duckDb: -9,
      muteOnNat: true,
    },
    themeOverrides: {
      name: 'travel-highlight',
      colors: {
        bgDark: 'rgba(15, 32, 36, 0.56)',
        bgCard: 'rgba(19, 42, 46, 0.84)',
        accentYellow: '#fdba74',
        accentCyan: '#fef08a',
        accentPink: '#67e8f9',
        mapTrack: '#fdba74',
        mapDot: '#fef08a',
      },
      typography: {
        captionWeight: 800,
        chapterSize: 58,
      },
    },
  },
];

export function listStylePresets() {
  return STYLE_PRESETS;
}

export function getStylePreset(styleId) {
  return STYLE_PRESETS.find((s) => s.id === styleId) || STYLE_PRESETS.find((s) => s.id === DEFAULT_STYLE_ID);
}

export function loadBaseTheme(customPath = null) {
  const p = customPath || path.join(VLOG_DIR, 'theme.json');
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

export function loadThemeForStyle(styleId = DEFAULT_STYLE_ID, customPath = null) {
  const base = loadBaseTheme(customPath);
  const preset = getStylePreset(styleId);
  if (!preset?.themeOverrides) return base;
  const ov = preset.themeOverrides;
  return {
    ...base,
    name: ov.name || base.name,
    colors: { ...base.colors, ...(ov.colors || {}) },
    typography: { ...base.typography, ...(ov.typography || {}) },
    caption: { ...base.caption, ...(ov.caption || {}) },
  };
}
