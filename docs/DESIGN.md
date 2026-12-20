# Thiết kế

- Cloudflare: Worker nhận slash command qua HTTP Interactions. Một Durable Object giữ kết nối Discord Gateway (WebSocket ra ngoài, heartbeat, resume, tự nối lại bằng alarm) để đọc tin nhắn thường. discord.js không chạy trên Workers nên viết tay. Cron Triggers cho check-in, nhắc hạn, tóm tắt tuần. D1 lưu dữ liệu. TypeScript.
- AI: Claude API qua fetch. `claude-haiku-5-5` cho chat và viết lại bản trạng thái. `claude-sonnet-5-5` chỉ cho tóm tắt Chủ nhật. Chat tự nhiên dùng tool calling của Haiku để thêm, xem, xong việc, đặt giờ nhắc, tìm kho lưu trữ. Bot nói tiếng Việt.
- Kênh: #việc (bảng việc được ghim, bot tự cập nhật), #check-in (chốt việc 09:00, hỏi tiến độ, nhắc hạn, streak), #trò-chuyện (chat tự do), #tóm-tắt-tuần. Mọi kênh chung, cả 3 cùng thấy.
- Cách dùng: nhắn bình thường là chính. Slash dự phòng, không gọi AI, vẫn chạy khi gateway rớt: /task add, /task done, /task list, /streak.
- Lịch (Europe/Helsinki, có giờ mùa hè, mọi ngày kể cả cuối tuần): 09:00 chốt việc trong ngày (thay check-in sáng 08:00; `WEEKDAY_MORNING_CHECKIN` và `WEEKEND_MORNING_CHECKIN`). 12:00, 15:00, 18:00 hỏi tiến độ bằng mẫu câu, không gọi AI. 21:00 hỏi tiến độ và gộp check-in tối (streak, nhắc hạn). Tóm tắt tuần Chủ nhật 21:30. Giờ nghỉ trưa 12:00–14:00 bot không tự nhắn thêm: câu 12:00 có cửa sổ 14 phút để gửi lại nếu lỗi hoặc cron trễ, không gửi sau 12:14; tin nhắc khác rơi vào khoảng này dời tới 14:00 và bot nói rõ giờ mới. Cô ấy nhắn thì bot vẫn trả lời. Việc chính mỗi ngày: Vẽ, Học tiếng Phần; từ 2027-01-06 thêm Bài trên trường công. Mỗi tên chỉ một việc mở mỗi ngày; ngày cũ chưa xong thì đóng, không xếp chồng. Cron chạy lại không tạo trùng. Cô ấy báo ốm thì dừng hỏi tiến độ và nhắc quá hạn đến hết ngày, đồng thời dời hạn. Khủng hoảng tinh thần thì dừng 24 giờ, không dời hạn. Việc vừa chốt cùng giờ xong được hỏi lại đúng ở câu tiến độ kế tiếp.
- Nhắc hạn: nhắc 1 ngày trước hạn trong tin 21:00, nhắc lại trong tin chốt 09:00 ngày đến hạn. Việc quá hạn chỉ nhắc MỘT lần trong tin 21:00. Giờ nhắc riêng từng việc ("nhắc lúc 15:00"); cron chạy mỗi 5 phút, trừ giờ nghỉ trưa thì chờ 14:00.
- Streak / bảng điểm theo ngày có check-in hoặc xong việc.
- Ngữ cảnh khi gọi AI: chỉ việc chưa xong, check-in 14 ngày gần nhất, bản "trạng thái hiện tại" ngắn (đang tập trung gì, thói quen, mục tiêu), ~20 tin nhắn gần nhất. Chủ nhật sau tóm tắt, bot hỏi "tuần sau giữ lại gì?" rồi viết lại bản trạng thái; không ai trả lời thì tự giữ việc chưa xong và ý chính. Phần còn lại vào kho lưu trữ (không xoá), tìm theo từ khoá (FTS5) qua một tool.
- Giọng bot: nghiêm, thẳng, ngắn, kiểu sếp giao việc và kiểm tiến độ. Không gợi ý nghỉ, không khen cho có; chỉ ghi nhận khi việc xong thật. Chưa làm được thì hỏi lý do, chia nhỏ, chốt việc và giờ xong. Không mỉa mai, không xúc phạm. Cô ấy báo ốm thì dời hạn. Cô ấy nói về khủng hoảng tinh thần thì bỏ giọng sếp, trả lời ân cần.
- Bot coach một người (COACHEE_USER_ID): việc, check-in, streak là của cô ấy. Tin của người khác vẫn vào ngữ cảnh.
- Key chỉ đọc từ Cloudflare secrets; người dùng tự đặt bằng `wrangler secret put` và tự deploy.
- Ngoài MVP: Pomodoro, Google Calendar.

# Bổ sung (quyết định 2026-12-01)

Hai mục dưới đây được ưu tiên khi khác với phần trên.

## Tin nhắc hạn không dùng AI

- Tin nhắc hạn (trước 1 ngày, sáng ngày đến hạn, giờ nhắc riêng, quá hạn) dùng mẫu câu tiếng Việt có sẵn, không gọi AI.
- Chỉ tóm tắt tuần, chat và viết lại bản trạng thái mới gọi Claude. Chốt việc 09:00, câu hỏi tiến độ và tin nhắc hạn dùng mẫu câu, không gọi AI.
- Cron 5 phút chỉ đọc D1, không gọi AI khi không có gì để gửi.

## Gợi ý việc tiếp theo

- Mỗi việc có thời gian ước tính (`estimate_minutes`) và độ phức tạp 1-3 (`complexity`).
- Một hàm thuần xếp hạng (không gọi AI) dựa trên độ gấp của hạn so với thời gian cần làm, và độ phức tạp so với lúc trong ngày (việc khó buổi sáng, việc nhỏ khi còn ít thời gian).
- Bot chốt việc chính lúc 09:00 bằng mẫu câu, không gọi AI. Khi được hỏi "làm gì tiếp?", Haiku diễn đạt đúng thứ tự hàm xếp hạng.
- Có `/task next` (không AI).
- Khi thêm việc bằng chat, Haiku tự ước lượng 2 trường nếu cô ấy không nói, và cô ấy sửa được; `/task add` có 2 tham số tuỳ chọn.

# Reset (decision 2026-12-20)

Takes precedence over the sections above where they differ.

- **Meaning**: she asks to start over. Every open task is set aside and she is treated as having none open. Nothing is deleted: the task row gets `status = 'reset'` and `reset_at` (migration `0003`). Done tasks, streak, check-ins, the weekly summaries, the archive and tasks already closed as `expired` are untouched.
- **Two paths**: `/reset` resets at once. A plain message from the coachee is classified by a pure function (`src/logic/reset.ts`), before the model is called: a clear command ("reset", "bắt đầu lại", "làm lại từ đầu", "start over", with or without diacritics, plus filler words) resets at once; a doubtful one ("làm lại", "reset bài tập", "xoá hết") asks once if anything is open. The pending question lives in `settings` (`reset_pending`: channel and expiry, 10 minutes). Her next message in that channel settles it: a yes resets, a no keeps everything, anything else drops the question and goes to the normal chat. A negation ("không reset", "don't want to start over") or a long message is never a reset. Messages from the owner never reset.
- **Reply**: a fixed template, no model call. "Đã xoá sổ N việc cũ. Hôm nay có việc gì?" (nothing open: "Không có việc nào đang mở. ..."). While a sick or crisis pause is active the question becomes "Có việc mới thì báo." so the bot does not push for work.
- **Why nothing else needed changing**: reminders, progress questions, the day lock, the board, the weekly summary, `/task list`, `/task next`, suggestions and the AI context all read `status = 'open'`, so reset rows drop out by themselves. Lookup by id (`findTasks`, `/task done #id`) refuses a reset row. A reminder time attached to a reset task is never sent; the row keeps its `remind_at` as history.
- **Also forgotten at reset**: the committed task (`progress_commitment`) and a waiting "yesterday not done" question for today.
- **Daily tasks**: reset marks today's standing tasks as made (`standing-made:<date>:<slug>`), so cron does not recreate them that local day, even if she resets before the first 09:00 run. The next local date has its own keys and gets its rows as usual. Rows she adds by hand after the reset stay.
- **Pause**: untouched. A reminder held by the pause is cancelled together with its task.
- **AI context**: for 14 days after a reset the context carries a short note that older tasks and plans in the state document, check-ins and messages no longer apply (`last_reset` setting).
