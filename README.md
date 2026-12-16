# Vlog Studio

Hệ thống sản xuất vlog tự động (giọng trước, hình sau) chạy hoàn toàn local trên folder ảnh/video gốc mà **không chạm hay thay đổi bất kỳ media nguồn nào**.

## Luồng sản xuất

```mermaid
flowchart TD
  S0["0 · Ingest (runner): probe ffprobe/EXIF, proxy 1080p CFR, thumbnail, contact sheet"] --> S1
  S1{"Có index sẵn?"} -->|có: MEDIA_INDEX.md / JSON| A1["Adapter -> media-index.json"]
  S1 -->|không| A2["Auto-index (thời gian/GPS + cắt cảnh) -> Agent đặt tên"]
  A1 --> U0{"Duyệt 1: events"}
  A2 --> U0
  U0 --> S2["1 · Script & Shot Plan: script.md, cues.json, shots.plan.json, pronounce.json"]
  S2 --> G1["Gate: plan-check + voice --check + contact sheet"]
  G1 --> U1{"Duyệt 2: script"}
  U1 --> S3["2 · Voice (runner): CIT Voice Studio tuần tự -> Whisper align -> voice.wav"]
  S3 --> S4["3 · Edit: edl.json theo frame thật + overlay từ theme.json"]
  S4 --> G2["Gate: verify EDL + ảnh QA mỗi cue"]
  G2 --> Q["QA thị giác (phiên agent chỉ đọc độc lập)"]
  Q --> U2{"Duyệt 3: edit (0 blocker/major)"}
  U2 --> S5["4 · Render (runner): MP4 16:9/9:16 + SRT + -14 LUFS + kiểm media"]
  S5 --> S6["5 · Deliver: chapters.txt, DESCRIPTION.md (nhãn AI), PROMPTS.md"]
  S6 --> G3["Gate cuối: kiểm toàn bộ thành phẩm + đối chiếu SHA-1 nguồn"]
```

## 1. Cài đặt (5 phút)

Yêu cầu: Node.js >= 20, `uv` (cài Python 3.12 vào `vlog/.venv`), Google Chrome / Chromium.

```bash
cd vlog
npm install
npm run setup
npm run doctor
```

## 2. Cài và chạy CIT Voice Studio (giọng tiếng Việt offline)

1. Cài đặt từ https://github.com/Cuongyd196/cit-voice-studio và mở ứng dụng (mặc định API tại `http://127.0.0.1:8001`).
2. Nếu chạy qua mạng LAN có API key, đặt biến môi trường (không ghi vào git):
   ```bash
   export CIT_BASE_URL="http://192.168.1.x:8001"
   export CIT_API_KEY="your-key"
   ```
3. Kiểm tra kết nối và giọng sẵn có:
   ```bash
   npm run doctor
   curl http://127.0.0.1:8001/voices
   ```

## 3. Làm vlog đầu tiên (10 phút)

```bash
# Tạo project mới đọc media từ folder cha (.)
npm run vlog -- new my-vlog --source . --voice "Tên giọng CIT" --target 6.5m --aspect 16:9

# Chạy tới bước index (dừng chờ duyệt 1)
npm run vlog -- run my-vlog --until index
npm run vlog -- approve my-vlog events

# Chạy bước script + plan-check (dừng chờ duyệt 2)
npm run vlog -- run my-vlog --until script
npm run vlog -- approve my-vlog script

# Sinh giọng -> dựng EDL -> verify -> ảnh QA (dừng chờ duyệt 3)
npm run vlog -- run my-vlog --until edit
# Mở projects/my-vlog/qa/auto/index.html kiểm tra; nếu cần góp ý:
# npm run vlog -- feedback my-vlog --cue 7 --code bad-crop --severity major "Cần chỉnh crop"
npm run vlog -- approve my-vlog edit

# Render MP4 + SRT và bàn giao (chương, mô tả, PROMPTS.md)
npm run vlog -- run my-vlog
npm run vlog -- report my-vlog
```

### Tùy chọn render
```bash
npm run vlog -- render my-vlog --aspect both --music none --loudness -14
# Hỗ trợ: --aspect 16:9|9:16|both, --music <file>|none, --no-captions, --loudness -14
```

## 4. Chạy test tự động
```bash
npm test
```
Bộ test dùng mock server CIT và media fixture tự sinh bằng `ffmpeg` (`testsrc2`, `sine`), không chạm vào media thật.

## 5. Xử lý sự cố thường gặp
- **CIT `/health` báo không kết nối được:** Mở app CIT Voice Studio trước khi chạy stage `voice`.
- **Lỗi `voice_id` không tồn tại (400):** Gọi `curl http://127.0.0.1:8001/voices` để lấy chính xác tên giọng có dấu của model đang nạp.
- **Lỗi `pnpm` chặn build script `ffmpeg-static`:** File `pnpm-workspace.yaml` đã khai báo `allowBuilds`; nếu thiếu binary, chạy lại `npm run setup`.
- **Điểm khớp Whisper < 0.4:** Kiểm tra lại `pronounce.json` hoặc câu quá nhiều từ ngoại không có phiên âm; sửa rồi chạy lại stage `voice` (các câu cũ tự dùng cache SHA-256).
