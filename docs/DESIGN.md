# Thiết kế

- Cloudflare: Worker nhận slash command qua HTTP Interactions. Một Durable Object giữ kết nối Discord Gateway (WebSocket ra ngoài, heartbeat, resume, tự nối lại bằng alarm) để đọc tin nhắn thường. discord.js không chạy trên Workers nên viết tay. Cron Triggers cho check-in, nhắc hạn, tóm tắt tuần. D1 lưu dữ liệu. TypeScript.
- AI: Claude API qua fetch. `claude-haiku-5-5` cho chat, check-in, nhắc. `claude-sonnet-5-5` chỉ cho tóm tắt Chủ nhật. Chat tự nhiên dùng tool calling của Haiku để thêm, xem, xong việc, đặt giờ nhắc, tìm kho lưu trữ. Bot nói tiếng Việt.
- Kênh: #việc (bảng việc được ghim, bot tự cập nhật), #check-in (sáng/tối, nhắc hạn, streak), #trò-chuyện (chat tự do), #tóm-tắt-tuần. Mọi kênh chung, cả 3 cùng thấy.
- Cách dùng: nhắn bình thường là chính. Slash dự phòng, không gọi AI, vẫn chạy khi gateway rớt: /task add, /task done, /task list, /streak.
- Lịch (Europe/Helsinki, có giờ mùa hè): mỗi ngày, kể cả thứ Bảy và Chủ nhật, check-in sáng 08:00 (kế hoạch hôm nay; giờ cuối tuần là hằng số riêng `WEEKEND_MORNING_CHECKIN`) và check-in tối 21:00 (tiến độ). Tóm tắt tuần Chủ nhật 21:30.
- Nhắc hạn: nhắc 1 ngày trước hạn trong check-in tối, nhắc lại trong check-in sáng ngày đến hạn. Việc quá hạn chỉ nhắc nhẹ MỘT lần trong check-in tối. Giờ nhắc riêng từng việc ("nhắc mình lúc 15:00"); cron chạy mỗi 5 phút.
- Streak / bảng điểm theo ngày có check-in hoặc xong việc.
- Ngữ cảnh khi gọi AI: chỉ việc chưa xong, check-in 14 ngày gần nhất, bản "trạng thái hiện tại" ngắn (đang tập trung gì, thói quen, mục tiêu), ~20 tin nhắn gần nhất. Chủ nhật sau tóm tắt, bot hỏi "tuần sau giữ lại gì?" rồi viết lại bản trạng thái; không ai trả lời thì tự giữ việc chưa xong và ý chính. Phần còn lại vào kho lưu trữ (không xoá), tìm theo từ khoá (FTS5) qua một tool.
- Giọng bot: nhẹ nhàng, hỗ trợ, không trách, không tạo cảm giác bị theo dõi.
- Bot coach một người (COACHEE_USER_ID): việc, check-in, streak là của cô ấy. Tin của người khác vẫn vào ngữ cảnh.
- Key chỉ đọc từ Cloudflare secrets; người dùng tự đặt bằng `wrangler secret put` và tự deploy.
- Ngoài MVP: Pomodoro, Google Calendar.

# Bổ sung (quyết định 2026-12-01)

Hai mục dưới đây được ưu tiên khi khác với phần trên.

## Tin nhắc hạn không dùng AI

- Tin nhắc hạn (trước 1 ngày, sáng ngày đến hạn, giờ nhắc riêng, quá hạn) dùng mẫu câu tiếng Việt có sẵn, không gọi AI.
- Chỉ check-in sáng/tối, tóm tắt tuần, chat và lời gợi ý việc mới gọi Claude.
- Cron 5 phút chỉ đọc D1, không gọi AI khi không có gì để gửi.

## Gợi ý việc tiếp theo

- Mỗi việc có thời gian ước tính (`estimate_minutes`) và độ phức tạp 1-3 (`complexity`).
- Một hàm thuần xếp hạng (không gọi AI) dựa trên độ gấp của hạn so với thời gian cần làm, và độ phức tạp so với lúc trong ngày (việc khó buổi sáng, việc nhỏ khi còn ít thời gian).
- Bot đưa 2-3 gợi ý trong check-in sáng và khi được hỏi "làm gì tiếp?"; Haiku chỉ diễn đạt, thứ tự lấy từ hàm xếp hạng.
- Có `/task next` (không AI).
- Khi thêm việc bằng chat, Haiku tự ước lượng 2 trường nếu cô ấy không nói, và cô ấy sửa được; `/task add` có 2 tham số tuỳ chọn.
