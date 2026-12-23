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
   - `cues.json` (mỗi câu 8-25 từ, hài hước tự nhiên, không liệt kê dàn trải, không chữ số; gắn `prosody` từng câu: `energetic|punchline|deadpan|shocked|warm|proud|natural`; gắn `chapterStamp` tối giản chỉ ở 4-5 mốc chuyển lớn; dùng `"silent": true, "audio": "nat"` cho đoạn giữ tiếng gốc).
   - `shots.plan.json` (gán segment thật cho từng cue, loại bỏ ảnh lỗi/AI gen lỗi, không lặp segment nếu không có `"repeatReason"`).
   - `pronounce.json` (bảng phiên âm tiếng Việt chuẩn: `AI -> ây ai`, `hackathon -> hách ca thon`, `Halloween -> ha lô win`, ...).
3. Runner chạy `plan-check` + `voice --check` và xuất `qa/plan/contact-*.jpg`.
4. Dừng để người dùng duyệt: `npm run vlog -- approve <id> script`.

## Stage 3: Giọng đọc (`voice`)
- **Giọng AI:** Do runner thực hiện (CIT Voice Studio hoặc Edge-TTS CIT bridge với giọng nữ trẻ trung tinh nghịch `Hoài My (Nữ - Trẻ trung tinh nghịch)` + prosody theo từng cue -> cache sha256 theo câu -> `faster-whisper` batch align mốc từng từ -> ghép `voice.wav` chuẩn biên frame 30 fps -> ghi `frames` thật vào `cues.json`).
- **Giọng đọc thật (thu âm 1 file `.m4a`/`.wav`):** Dùng `faster-whisper` tách lời theo mốc từ, cắt bỏ các đoạn đọc lại/vấp/từ lặp, cắt khoảng lặng suy nghĩ nội câu (`> 0.14s-0.18s`) bằng `src/python/audio_fit.py`, có thể tăng tốc nhẹ `1.15x-1.18x` giữ cao độ nếu nhịp đọc chậm, lọc sạch và cân bằng động lực bằng `src/python/audio_effects.py` (`pedalboard`: `highpass` + `compressor` + `gain`).
- Rà bảng điểm Whisper từng câu; sửa phiên âm và sinh lại các câu điểm thấp cho tới khi không còn cảnh báo `< 0.65`.

## Stage 4: Dựng EDL & QA Thị giác (`edit`, `verify`, `qa-visual`)
1. Dựng hoặc tinh chỉnh `projects/<id>/edl.json` bám sát `voice.timing.json`:
   - `duration === voiceTiming.totalFrames`.
   - Cắt trước đầu từ khóa vài frame, không cắt giữa từ.
   - Chọn tỉ lệ khung hình theo đa số clip nguồn (`9:16` khi phần lớn quay dọc điện thoại để tràn viền 100%, `16:9` khi quay ngang). Không lặp lại cùng một clip quá nhiều lần; nếu bỏ cảnh quay nhạy cảm/không an toàn thì phải cắt luôn câu thoại nhắc đến cảnh đó.
   - Mọi ảnh/video khác tỉ lệ đích hiển thị `contain` đủ 100% khung hình trên nền mờ (không crop mất chủ thể, không viền đen); ảnh tĩnh dùng Ken Burns 2x supersampling mượt, không rung.
   - Phụ đề `Caption` chữ trắng nổi `Be Vietnam Pro` 800 viền tối mềm (không hộp xám AI slop), <= 2 dòng x 42 ký tự, không chồng frame, ngắt theo dấu câu, nằm trong safe zone 5%.
   - Rà phụ đề loại bỏ câu văn mẫu, cảm giác marketing, lời chào kết lặp 2 lần hoặc sai tên địa điểm.
2. Chạy `npm run verify -- <id>` để kiểm tra toàn bộ ràng buộc và xuất ảnh `qa/auto/cue-NN-{a,b,c}.png` + `qa/auto/index.html`.
3. Chạy phiên QA độc lập (chỉ đọc, context sạch) trên packet ở thư mục tạm ngoài `vlog/`. Trả JSON finding `[{ cue, code, severity, message }]` với `code` cố định (`text-overflow`, `overlap`, `unreadable`, `covers-face`, `bad-crop`, `black-bars`, `jump-cut`, `shaky`, `exposure`, `off-story`, `repetitive`, `other`).
4. Còn `blocker` hoặc `major` -> sửa `edl.json` -> verify + QA lại. Hết lỗi chặn mới cho phép `npm run vlog -- approve <id> edit`.

## Stage 5 & 6: Render & Bàn giao (`render`, `deliver`)
1. Runner render MP4 1920x1080 (và 9:16 nếu chọn), 30 fps CFR, H.264 + AAC, ghép nhạc nền vui vẻ (`--music`, có thể sinh sẵn bằng `src/python/generate_vlog_bgm.py`, tự duck dưới lời đọc và tắt hẳn trong đoạn `nat`), chuẩn hóa `-14 ± 1 LUFS`, xuất `.srt`, `transcript.txt`, kiểm `ffprobe` + `blackdetect` và trích 6 frame vào `qa/final/`.
2. **Bắt buộc mở xem 6 ảnh trong `qa/final/`** để kiểm chứng thị giác trên MP4 thành phẩm.
3. Chạy `deliver` để sinh `chapters.txt`, `DESCRIPTION.md` (có nhãn giọng AI), `PROMPTS.md` và kiểm lại SHA-1 nguồn.
