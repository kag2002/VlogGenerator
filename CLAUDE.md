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

## 2. Nguyên tắc vận hành & chuẩn chất lượng mặc định (đóng gói từ bản v3)
- **Giọng trước, hình sau:** Khóa lời (`cues.json`) -> sinh giọng có `prosody` từng câu (CIT Voice Studio hoặc Edge-TTS bridge giọng `Hoài My (Nữ - Trẻ trung tinh nghịch)`) -> đo khớp `faster-whisper` (`min >= 0.65`) -> dựng `edl.json` bám đúng frame thật -> verify + QA thị giác -> render MP4 + nhạc nền ducking thông minh -> bàn giao.
- **Không crop & không rung:** Mọi ảnh/video khác tỉ lệ 16:9 (dọc, vuông 1:1, 4:3, siêu rộng) hiển thị `contain` đủ 100% khung hình trên nền blur; ảnh tĩnh dùng Ken Burns 2x supersampling chống rung.
- **Không AI slop:** Phụ đề chữ trắng nổi `Be Vietnam Pro` 800 viền tối mềm (không hộp xám), chỉ đặt 4-5 dấu chương tối giản (`chapterStamp`), không gắn nhãn hộp màu đại trà.
- **Nhạc nền thông minh:** Tự tạo bằng `src/python/generate_vlog_bgm.py` (hoặc file người dùng đưa), tự hạ dưới lời đọc và tắt hẳn trong đoạn âm thanh gốc `nat` (piano, guitar, ban nhạc, lời nói gốc).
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
