# Hướng dẫn làm việc cho Agent trong Vlog Studio (`vlog/`)

## 1. Luật bắt buộc (tuyệt đối tuân thủ)
1. **Media nguồn là bất khả xâm phạm:** Không di chuyển, đổi tên, ghi đè, xóa hay convert tại chỗ bất kỳ file ảnh/video nào ở thư mục gốc (`..`). Hệ thống chỉ đọc. Đối chiếu lại `vlog/source-manifest.json` sau mỗi phase.
2. **Phạm vi file:** Toàn bộ code nằm trong `vlog/`. Dữ liệu theo từng vlog nằm trong `vlog/projects/<id>/`. Không rải file ra thư mục gốc.
3. **Git an toàn:** Repo git nằm trong `vlog/`. Không commit media, `projects/*/`, `.cache/`, `.venv/`, `node_modules/`, `.env`. Không bao giờ `git push`.
4. **Không bí mật:** Đọc API key qua biến môi trường (`CIT_API_KEY`, `CIT_BASE_URL`), không in ra log hoặc ghi vào file commit.
5. **Không tự tạo asset:** Không sinh ảnh AI, không tải stock/footage/logo. Đồ họa duy nhất là chữ và hình học do code vẽ (`src/overlays/components.js`).
6. **Không bịa nội dung:** Lời kể chỉ dựa trên `media-index.json`, hình ảnh thật hoặc thông tin người dùng cung cấp.
7. **QA thị giác thực sự:** Luôn mở xem ảnh trong `qa/plan/`, `qa/auto/` và `qa/final/` sau khi chạy verify/render.
8. **Minh bạch AI:** `deliver/DESCRIPTION.md` và `PROMPTS.md` bắt buộc ghi rõ dòng `Giọng đọc được tạo bằng AI (CIT Voice Studio · <engine> · <voice>)`.

## 2. Nguyên tắc vận hành & chuẩn chất lượng mặc định (đóng gói từ bản v3+)
- **Giọng trước, hình sau:** Khóa lời (`cues.json`) -> sinh giọng AI (CIT Voice Studio hoặc Edge-TTS bridge giọng `Hoài My (Nữ - Trẻ trung tinh nghịch)`) **hoặc cắt ghép từ bản thu giọng thật của người dùng** -> xử lý hậu kỳ `pedalboard` (`src/python/audio_effects.py`) & cắt khoảng lặng/từ lặp (`src/python/audio_fit.py`, có thể tăng tốc nhẹ `1.15x-1.18x` giữ cao độ) -> đo khớp `faster-whisper` (`min >= 0.65`) -> dựng `edl.json` bám đúng frame thật -> verify + QA thị giác -> render MP4 + nhạc nền ducking thông minh -> bàn giao.
- **Tỉ lệ khung hình theo đa số tư liệu:** Nếu phần lớn clip gốc quay dọc (`9:16` bằng điện thoại), xuất mặc định bản dọc `9:16` (`1080x1920`) để tràn viền 100%, tránh nền mờ 2 bên không cần thiết. Chỉ ảnh/clip khác tỉ lệ mới dùng `contain` trên nền blur; ảnh tĩnh dùng Ken Burns 2x supersampling chống rung.
- **Tăng tốc phần cứng & âm lượng an toàn:** Tự động dùng `h264_videotoolbox` trên macOS Apple Silicon (fallback `libx264` trên máy khác, hoặc ép bằng `VLOG_ENCODER=libx264`), chuẩn hóa `loudnorm` mục tiêu `-14 LUFS` với `TP=-1.6` để tránh AAC overshoot vượt `-1.0 dBTP`.
- **Biên tập sạch & an toàn nội dung (lưu ý của người dùng):**
  - Không lặp lại cùng một clip quá nhiều lần; cắt bỏ đoạn nói thừa, văn mẫu, cảm giác marketing ("mình quay chậm lại cho các bạn xem"), lặp lời chào kết.
  - Khi cắt bỏ cảnh quay nhạy cảm/vi phạm an toàn (ví dụ người ngồi xe máy không đội mũ bảo hiểm), phải cắt đồng bộ cả câu thoại nhắc đến chi tiết đó.
  - Kiểm tra kỹ danh xưng địa điểm/tòa nhà và chi tiết sự kiện theo đúng thực tế người dùng cung cấp.
- **Không AI slop:** Phụ đề chữ trắng nổi `Be Vietnam Pro` 800 viền tối mềm (không hộp xám), chỉ đặt 4-5 dấu chương tối giản (`chapterStamp`), không gắn nhãn hộp màu đại trà.
- **Nhạc nền thông minh:** Tự tạo bằng `src/python/generate_vlog_bgm.py` (nhịp tươi sáng `112-114 BPM`, ưu tiên tìm file trong `projects/<id>/music/`), mức `0.22` dưới lời đọc, `0.42` lúc intro và tắt hẳn (`0.0`) trong đoạn âm thanh gốc `nat`.
- Dừng đúng 3 điểm duyệt của người dùng: `events`, `script`, `edit`.

## 3. Lệnh CLI chuẩn (chạy trong `vlog/`)
```bash
npm run doctor
npm run setup
npm run vlog -- new <id> [--source .] [--voice "Tên giọng"] [--target 6.5m] [--aspect 16:9]
npm run vlog -- run <id> [--stage ingest|index|script|voice|edit|render|deliver] [--until <stage>]
npm run vlog -- status <id>
npm run vlog -- approve <id> <events|script|edit>
npm run vlog -- feedback <id> --cue <n> --code <code_name> --severity blocker|major|minor "<mô tả>"
npm run verify -- <id>
npm run vlog -- report <id>
npm test
```

## 4. Quy trình chi tiết
Đọc skill `.agents/skills/make-vlog/SKILL.md` trước khi chạy các stage cần phán đoán của agent (`index`, `script`, `edit`, `qa-visual`, `deliver`).
