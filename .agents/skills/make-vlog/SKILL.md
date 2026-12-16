---
name: make-vlog
description: Quy trình chuẩn từng stage cho agent khi dựng vlog trong Vlog Studio (index, script, edit, visual QA, deliver).
---

# Quy trình làm việc theo từng Stage

## Stage 0 & 1: Ingest & Index (`ingest`, `index`)
1. Runner đã quét media và tạo `projects/<id>/ingest.json`, `qa/ingest/sheet-*.jpg` và `media-index.json`.
2. Nếu `media-index.json` có `source: "auto"`, mở từng contact sheet để đặt `title`, `summary`, `tags`, `focus` (`[x, y]`), `importance` cho mỗi sự kiện. Không chắc tên người hoặc địa danh thì để `null` và hỏi người dùng.
3. Dừng để người dùng duyệt: `npm run vlog -- approve <id> events`.

## Stage 2: Kịch bản & Shot Plan (`script`)
1. Đọc `templates/script-vlog.md` và `projects/<id>/media-index.json`.
2. Tạo 4 file trong `projects/<id>/`:
   - `script.md` (có mục `## Tiêu chí QA`).
   - `cues.json` (mỗi câu 8-25 từ, không chữ số, không viết tắt; dùng `"silent": true, "audio": "nat"` cho đoạn giữ tiếng gốc).
   - `shots.plan.json` (gán segment thật cho từng cue, không lặp segment nếu không có `"repeatReason"`).
   - `pronounce.json` (bảng phiên âm từ tiếng Anh/tên riêng gửi CIT).
3. Runner chạy `plan-check` + `voice --check` và xuất `qa/plan/contact-*.jpg`.
4. Dừng để người dùng duyệt: `npm run vlog -- approve <id> script`.

## Stage 3: Giọng đọc (`voice`)
- Do runner thực hiện hoàn toàn (CIT Voice Studio tuần tự -> cache sha256 theo câu -> `faster-whisper` align mốc từng từ -> ghép `voice.wav` chuẩn biên frame 30 fps -> ghi `frames` thật vào `cues.json`).

## Stage 4: Dựng EDL & QA Thị giác (`edit`, `verify`, `qa-visual`)
1. Dựng hoặc tinh chỉnh `projects/<id>/edl.json` bám sát `voice.timing.json`:
   - `duration === voiceTiming.totalFrames`.
   - Cắt trước đầu từ khóa vài frame, không cắt giữa từ.
   - Ảnh tĩnh <= 5s kèm Ken Burns theo `focus`; video dọc trong 16:9 tự có nền blur (không viền đen).
   - Phụ đề `Caption` <= 2 dòng x 42 ký tự, nằm trong vùng an toàn 5%, dùng màu từ `theme.json`.
2. Chạy `npm run verify -- <id>` để kiểm tra toàn bộ ràng buộc và xuất ảnh `qa/auto/cue-NN-{a,b,c}.png` + `qa/auto/index.html`.
3. Chạy phiên QA độc lập (chỉ đọc, context sạch) trên packet ở thư mục tạm ngoài `vlog/`. Trả JSON finding `[{ cue, code, severity, message }]` với `code` cố định (`text-overflow`, `overlap`, `unreadable`, `covers-face`, `bad-crop`, `black-bars`, `jump-cut`, `shaky`, `exposure`, `off-story`, `repetitive`, `other`).
4. Còn `blocker` hoặc `major` -> sửa `edl.json` -> verify + QA lại. Hết lỗi chặn mới cho phép `npm run vlog -- approve <id> edit`.

## Stage 5 & 6: Render & Bàn giao (`render`, `deliver`)
1. Runner render MP4 1920x1080 (và 9:16 nếu chọn), 30 fps CFR, H.264 + AAC, chuẩn hóa `-14 ± 1 LUFS`, xuất `.srt`, `transcript.txt`, kiểm `ffprobe` + `blackdetect` và trích 6 frame vào `qa/final/`.
2. **Bắt buộc mở xem 6 ảnh trong `qa/final/`** để kiểm chứng thị giác trên MP4 thành phẩm.
3. Chạy `deliver` để sinh `chapters.txt`, `DESCRIPTION.md` (có nhãn giọng AI), `PROMPTS.md` và kiểm lại SHA-1 nguồn.
