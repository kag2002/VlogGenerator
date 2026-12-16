import test from 'node:test';
import assert from 'node:assert/strict';
import { validatePlan } from '../src/stages/plan-check.js';

const mediaIndex = {
  media: [
    { id: 'm1', path: 'a.jpg', type: 'image', hasAudio: false, duration: null },
    { id: 'm2', path: 'b.mp4', type: 'video', hasAudio: true, duration: 10 },
    { id: 'm3', path: 'c.mp4', type: 'video', hasAudio: false, duration: 8 },
  ],
  events: [
    {
      id: 'e01',
      title: 'Test Event',
      segments: [
        { id: 'e01s01', media: 'm1', in: 0, out: 4 },
        { id: 'e01s02', media: 'm2', in: 0, out: 8 },
        { id: 'e01s03', media: 'm3', in: 0, out: 6 },
      ],
    },
  ],
};

test('validatePlan passes valid plan and allows repeat when repeatReason is provided', () => {
  const cues = [
    { n: 1, section: 'Intro', text: 'Xin chào mọi người đến với hành trình hôm nay.', seconds: 4 },
    { n: 2, section: 'Main', silent: true, audio: 'nat', seconds: 3, text: '' },
    { n: 3, section: 'Outro', text: 'Cảm ơn mọi người đã theo dõi nhé.', seconds: 3 },
  ];
  const shotsPlan = {
    cues: {
      '1': [{ segment: 'e01s01', role: 'photo', audio: 'mute' }],
      '2': [{ segment: 'e01s02', role: 'aroll', audio: 'nat' }],
      '3': [{ segment: 'e01s01', role: 'photo', audio: 'mute', repeatReason: 'callback' }],
    },
  };
  const res = validatePlan({ mediaIndex, cues, shotsPlan, pronounce: { AI: 'ây ai' } });
  assert.equal(res.ok, true, res.errors.join('\n'));
});

test('validatePlan catches digits, missing segments, silent nat without audio, and unreasoned repeats', () => {
  const cues = [
    { n: 1, text: 'Có 1000 học viên tham dự.', seconds: 4 },
    { n: 2, silent: true, audio: 'nat', seconds: 3, text: '' },
    { n: 3, text: 'Câu lặp lại cảnh cũ.', seconds: 3 },
  ];
  const shotsPlan = {
    cues: {
      '1': [{ segment: 'e01s01', role: 'photo', audio: 'mute' }],
      '2': [{ segment: 'e01s03', role: 'aroll', audio: 'nat' }],
      '3': [{ segment: 'e01s01', role: 'photo', audio: 'mute' }, { segment: 'does-not-exist', role: 'broll', audio: 'mute' }],
    },
  };
  const res = validatePlan({ mediaIndex, cues, shotsPlan });
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => e.includes('chữ số')));
  assert.ok(res.errors.some((e) => e.includes('không có âm thanh gốc')));
  assert.ok(res.errors.some((e) => e.includes('bị lặp')));
  assert.ok(res.errors.some((e) => e.includes('không tồn tại')));
});
