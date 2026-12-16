import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMediaIndexMarkdown } from '../src/indexers/markdown-adapter.js';
import { clusterMediaIntoEvents, haversineKm } from '../src/indexers/auto-index.js';

test('parseMediaIndexMarkdown parses beats, images, and timestamped video events', () => {
  const sample = `# Mục lục
## 1. Phân nhóm tư liệu theo mạch kịch bản (1 đến 18)

### 1. Công ty đầu tiên (1 file)
- **[Ảnh]** \`A.jpg\`: Bàn làm việc
- **[Video]** \`B.MOV\` (5.0s): Họp dự án

## 2. Mục lục chi tiết 32 ảnh

| File | Độ phân giải | Ngày tạo | Mục kịch bản | Intro 0.1s | Mô tả nội dung | Ghi chú |
|---|---|---|---|---|---|---|
| \`A.jpg\` | 1920x1080 | 2025-01-01 | 1. Công ty đầu tiên | Có | Bàn làm việc | Rõ nét |

## 3. Mục lục chi tiết 59 video và mốc thời gian sự kiện

### \`B.MOV\` (5.0s | 1920x1080 | 5.0MB | 2025-01-02)
- **Mục kịch bản:** 1. Công ty đầu tiên
- **Tóm tắt:** Họp dự án
- **Âm thanh gốc:** Có tiếng nói rõ, nên giữ.
- **Phù hợp intro 0.1s:** Có
- **Mốc thời gian sự kiện:**
  - \`0:00-0:03\`: Thảo luận quanh bàn
  - \`0:03-0:05\`: Ghi chú lên bảng
`;

  const parsed = parseMediaIndexMarkdown(sample);
  assert.equal(parsed.beats.length, 1);
  assert.equal(parsed.beats[0].beatNum, 1);
  assert.equal(parsed.beats[0].files.length, 2);
  assert.equal(parsed.images.get('A.jpg')?.introCandidate, true);
  assert.equal(parsed.videos.get('B.MOV')?.events.length, 2);
});

test('clusterMediaIntoEvents splits by 45 min time gap or 1.5 km GPS gap', () => {
  const items = [
    { id: 'm1', takenAt: '2026-05-10T08:00:00+07:00', gps: [20.9888, 105.9441] },
    { id: 'm2', takenAt: '2026-05-10T08:20:00+07:00', gps: [20.9890, 105.9445] },
    // Same time window, > 2 km away -> new event
    { id: 'm3', takenAt: '2026-05-10T08:30:00+07:00', gps: [21.0200, 105.9445] },
    // Same GPS, > 60 min later -> new event
    { id: 'm4', takenAt: '2026-05-10T10:00:00+07:00', gps: [21.0200, 105.9445] },
  ];

  assert.ok(haversineKm(items[1].gps, items[2].gps) > 1.5);
  const clusters = clusterMediaIntoEvents(items, { timeGapMinutes: 45, gpsGapKm: 1.5 });
  assert.equal(clusters.length, 3);
  assert.deepEqual(clusters.map((c) => c.map((x) => x.id)), [['m1', 'm2'], ['m3'], ['m4']]);
});
