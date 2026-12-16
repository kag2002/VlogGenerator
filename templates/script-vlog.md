# Template kịch bản Vlog Studio

## 1. Cấu trúc chuẩn
1. **Hook / Mở đầu (<= 8 giây):** Khung hình ấn tượng nhất (hoặc montage điểm nhanh 20 cảnh 0.1 giây) tạo tò mò ngay lập tức, không nhồi lời quá dày.
2. **Hành trình theo thời gian:** Mở từ bối cảnh trước khi bắt đầu -> bước ngoặt -> trải nghiệm thực tế -> các mối quan hệ / khoảnh khắc đời thường.
3. **Cao trào:** Thành quả, dấu mốc đáng nhớ nhất hoặc bài học thay đổi bản thân.
4. **Kết & Lời chào / CTA:** Thông điệp đọng lại + lời cảm ơn và hẹn gặp lại tự nhiên.

## 2. Luật viết lời (`cues.json`)
- Mỗi câu đọc là một cue dài **8 đến 25 từ**, văn nói tự nhiên theo ngôi kể đã chốt.
- **Không dùng chữ số** trong `text` (viết chữ: `hai mươi`, `một nghìn`, `hai mươi tháng mười một`).
- **Không viết tắt** khó đọc trong `text` (hoặc khai báo rõ cách đọc trong `pronounce.json`).
- Khoảnh khắc cần nghe âm thanh gốc (tiếng đàn, tiếng nói chuyện, tiếng sân khấu): tạo cue riêng có `"silent": true, "audio": "nat"` và thời lượng `"seconds"` cụ thể.
- Tuyệt đối không bịa chi tiết ngoài `media-index.json`, hình ảnh thật hoặc thông tin người dùng cung cấp.

## 3. Luật chọn shot (`shots.plan.json`)
- Mỗi segment chỉ dùng tối đa 1 lần (nếu lặp vì dụng ý intro/so sánh thì phải ghi rõ `"repeatReason"`).
- Tổng thời lượng segment cho mỗi cue phải phủ đủ thời lượng dự kiến của cue đó.
- Cue `nat` bắt buộc trỏ tới video có `hasAudio: true`.

## Tiêu chí QA
- **Khớp nội dung (`off-story`):** Hình ảnh đang chiếu phải khớp trực tiếp sự kiện mà lời đọc đang nhắc tới tại đúng giây đó.
- **An toàn chữ (`text-overflow`, `overlap`, `unreadable`, `covers-face`):** Phụ đề tối đa 2 dòng x 42 ký tự, nằm trong vùng an toàn 5%, có nền/viền tương phản, hiển thị đủ dấu tiếng Việt và không che khuôn mặt/điểm focus.
- **Khung hình (`black-bars`, `bad-crop`):** Video dọc trong khung 16:9 phải có nền blur từ chính clip đó, tuyệt đối không có viền đen hai bên.
- **Nhịp & chất lượng (`jump-cut`, `shaky`, `exposure`, `repetitive`):** Nhịp cắt 1.5-5 giây (trừ intro montage 0.1s có chủ đích), không lặp cảnh vô ý, không cắt giữa từ khóa.
