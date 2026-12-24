# discord-study-coach

A Discord bot that tracks study and work progress on a private server. It keeps a pinned task board, sets the day's work each morning, asks for progress on a fixed schedule, reminds about deadlines, and posts a weekly summary. The coachee can manage tasks in ordinary chat. Slash commands cover the same core actions and still run if the Gateway connection drops.

The bot runs on Cloudflare Workers. Slash commands arrive over HTTP Interactions. One Durable Object holds the Discord Gateway connection so the bot can read ordinary messages. Cron Triggers drive the day lock, progress questions, and deadline reminders. D1 stores the data. The Claude API is used for chat, rewriting the current-state document, and the Sunday weekly summary. Design notes: [docs/DESIGN.md](docs/DESIGN.md).

## What it is for

Study and work on a small Discord server still need a daily record: what was committed, what got done, and what is due next. This bot keeps that record in the channels people already use, on a fixed local schedule, without a separate app.

## Features

- Short, direct coach tone. Day-lock, progress, and reminder messages use fixed templates and do not call the model.
- Four channels: a pinned task board, check-in and progress, free chat, and a weekly summary.
- Daily schedule in `Europe/Helsinki`, including daylight saving time: day lock at 09:00, progress questions at 12:00, 15:00, 18:00, and 21:00, weekly summary on Sunday at 21:30.
- Standing daily tasks created once per local date. A later cron run does not insert duplicates. An unfinished copy from an earlier day is closed, and the bot asks why yesterday's was not done.
- Follow-up on commitments: when a task and a finish time are agreed in chat, the next progress question asks about that task.
- Weekly memory: after the Sunday summary the bot asks what to keep, updates its current-state document, and copies older material to a searchable archive.
- Streak of consecutive local days with a check-in or a completed task.
- Deadline reminders, per-task reminder times, and a lunch quiet window from 12:00 to 14:00.
- Plain-language chat that can add, list, edit, and complete tasks, set reminders, and search the archive. The model uses tool calling for those actions.
- Next-task ranking from deadline urgency, estimated minutes, and complexity. Available in chat and as `/task next`.
- Sick or crisis pause: scheduled messages stop (day lock, progress questions, reminders, weekly summary). A sick pause lasts for the rest of the day and moves due and overdue deadlines to tomorrow. A crisis pause lasts 24 hours and leaves deadlines alone. Per-task reminders that fall inside a pause move to a later day.
- `/reset` or a clear start-over message sets every open task aside. Nothing is deleted.
- Slash commands that do not call the model: `/task add`, `/task done`, `/task list`, `/task next`, `/streak`, `/reset`.

## Stack

- TypeScript on Cloudflare Workers
- HTTP Interactions for slash commands
- Durable Object Gateway client with heartbeat, resume, and reconnect. discord.js is not used; it does not run on Workers.
- Cron Triggers every 5 minutes
- D1, including FTS5 archive search
- Claude API over `fetch`: `claude-haiku-5-5` for chat and rewriting the current-state document; `claude-sonnet-5-5` for the Sunday weekly summary
- The bot replies in Vietnamese

## What the bot does

| Channel | What the bot does |
| --- | --- |
| `#việc` | Keeps a pinned task-board message and updates it. Replies when someone writes there. |
| `#check-in` | Day lock at 09:00, progress questions, deadline reminders, streak. Messages from the coachee are recorded as check-ins. |
| `#trò-chuyện` | Free chat. Add, list, and complete tasks, set reminder times, and search the archive in ordinary language. |
| `#tóm-tắt-tuần` | Sunday evening summary, then the question of what to keep for next week. Only the answer to that question is read as the weekly reply. |

Schedule (`Europe/Helsinki`, including daylight saving time):

| When | What |
| --- | --- |
| Every day 09:00 | Day lock, including weekends: create standing daily tasks if they are missing, and remind about tasks due that day. Template text, no AI call |
| Every day 12:00 | Progress question. 14-minute window (retry if the send fails or cron is a few minutes late; nothing after 12:14). Template text, no AI call |
| 12:00–14:00 | No extra automatic messages. A reminder that falls in this window is sent at 14:00. Replies to incoming messages still go out |
| Every day 15:00 and 18:00 | Progress question. Template text, no AI call |
| Every day 21:00 | Progress question, streak, reminder for tasks due tomorrow, and a one-time reminder for each overdue task. Combined with the evening check-in |
| Sunday 21:30 | Weekly summary and question |
| Monday 20:00 | Answer deadline. If there is no reply, the bot keeps unfinished tasks and the main points |
| Every 5 minutes | Send due per-task reminders, except during the lunch quiet window |

Standing daily tasks are created once per local date. A later cron run does not insert duplicates. While a sick or crisis pause is active, none of the scheduled messages above are sent.

Change the day-lock time in `WEEKDAY_MORNING_CHECKIN` and `WEEKEND_MORNING_CHECKIN` in [src/logic/schedule.ts](src/logic/schedule.ts) (`HH:MM`, before 23:00). Both are currently `09:00`.

Day-lock, progress, and reminder messages use fixed templates and do not call the model. The model is called only for chat, rewriting the current-state document, and the weekly summary (`claude-haiku-5-5`; the Sunday summary uses `claude-sonnet-5-5`).

Slash commands (no AI call; they still run if the Gateway connection drops): `/task add`, `/task done`, `/task list`, `/task next`, `/streak`, `/reset`.

### Reset

When the coachee wants to start over, the bot sets aside **every open task** and treats the list as empty. Nothing is deleted.

- **`/reset`** resets at once, with no question.
- **Plain messages** from the coachee (Vietnamese or English, with or without diacritics): "reset", "bắt đầu lại", "làm lại từ đầu", "start over" and similar reset at once. A doubtful message ("làm lại", "reset bài tập", "xoá hết") makes the bot ask once, "Xoá sổ N việc đang mở và làm lại từ đầu?". The next message in that channel decides: "ừ", "có", "ok", "yes" resets; "không", "thôi", "no" keeps everything; anything else drops the question and is answered as a normal message. The question lapses after 10 minutes. If nothing is open, a doubtful message is left to the normal chat.
- **Reply**: a fixed Vietnamese line, no AI call: "Đã xoá sổ N việc cũ. Hôm nay có việc gì?" While a sick or crisis pause is active the question is replaced by "Có việc mới thì báo."

What changes:

| | After a reset |
| --- | --- |
| Open tasks | Status `reset`, with `reset_at`. Title, deadline and notes stay in D1 |
| Done tasks, streak, check-ins, weekly summaries, archive | Unchanged. Tasks already closed as expired stay expired and still show in the weekly "not done" list |
| Reminders | A reset task's own reminder time, deadline reminders and overdue nudges are never sent |
| Progress questions, day lock, board, `/task list`, `/task next`, AI suggestions | Read open tasks only, so reset tasks are gone |
| Committed task | Forgotten, so the next progress question is the generic one |
| "Yesterday not done" question | Dropped if still waiting |
| Standing daily tasks | Not created again for the rest of that local day, even if the reset happens before the 09:00 lock. Created as usual the next morning |
| Pause (sick or crisis) | Left running. A reminder held by the pause is cancelled with its task |
| AI context | Gets a note, for 14 days, that older tasks and plans no longer apply |

A reset task cannot be completed or edited from chat or `/task done`.

## Cài đặt (người dùng tự làm)

Hướng dẫn rút gọn từng bước cho Windows + PowerShell: [docs/cai-dat-tung-buoc.md](docs/cai-dat-tung-buoc.md).

Mọi lệnh đụng tới tài khoản thật (`wrangler login`, `wrangler d1 create`, `wrangler d1 migrations apply --remote`, `wrangler secret put`, `wrangler deploy`, đăng ký slash command) **do bạn tự chạy**. Không dán token hay API key vào file trong repo, vào chat với AI, hay vào commit.

Cần có: Node.js 22.18 trở lên, tài khoản Cloudflare dùng gói Workers Paid, API key của Anthropic, và một server Discord bạn quản lý.

```sh
npm install
npm test
npm run typecheck
```

### 1. Tạo app Discord

Vào [Discord Developer Portal](https://discord.com/developers/applications) → **New Application**.

1. **General Information**: chép **Application ID** và **Public Key**.
2. **Bot**: bấm **Reset Token** và chép token (chỉ hiện một lần).
3. **Bot → Privileged Gateway Intents**: bật **Message Content Intent** (bắt buộc, nếu không bot không đọc được nội dung tin). **Server Members** và **Presence** không cần bật.
4. Nếu muốn chỉ mình bạn mời được bot: ở tab **Installation** đặt **Install Link** là **None**, rồi ở tab **Bot** tắt **Public Bot**.

### 2. Mời bot vào server

Bot cần các quyền:

| Quyền | Để làm gì |
| --- | --- |
| View Channels | Thấy 4 kênh |
| Send Messages | Gửi tin |
| Read Message History | Sửa và ghim bảng việc |
| Pin Messages | Ghim bảng việc. Discord đã tách quyền này khỏi **Manage Messages**; chỉ có Manage Messages thì không ghim được, nên bot không cần Manage Messages |
| Use Application Commands | Slash command |

Mở link sau (thay `APPLICATION_ID`), chọn server rồi **Authorize**:

```
https://discord.com/oauth2/authorize?client_id=APPLICATION_ID&scope=bot+applications.commands&permissions=2251801961237504
```

### 3. Tạo 4 kênh

Tạo 4 kênh chữ: `#việc`, `#check-in`, `#trò-chuyện`, `#tóm-tắt-tuần`. Cả 3 thành viên cùng thấy. Nếu kênh để riêng tư, thêm bot (hoặc vai trò của bot) vào từng kênh.

### 4. Lấy các ID

Discord → **User Settings → Advanced** → bật **Developer Mode**. Sau đó bấm chuột phải và chọn **Copy ID** (Server ID, Channel ID, User ID):

| Biến | Lấy từ |
| --- | --- |
| `GUILD_ID` | Tên server |
| `CHANNEL_TASKS_ID` | `#việc` |
| `CHANNEL_CHECKIN_ID` | `#check-in` |
| `CHANNEL_CHAT_ID` | `#trò-chuyện` |
| `CHANNEL_WEEKLY_ID` | `#tóm-tắt-tuần` |
| `COACHEE_USER_ID` | Người được coach (việc, check-in, streak là của người này) |
| `OWNER_USER_ID` | Người còn lại |

### 5. Tạo database D1 và điền cấu hình

```sh
npx wrangler login
npx wrangler d1 create discord-study-coach
```

Mở [wrangler.jsonc](wrangler.jsonc):

- thay `database_id` bằng id vừa nhận (nếu wrangler đề nghị tự thêm binding mới, từ chối và sửa tay chỗ có sẵn; binding phải tên `DB`);
- thay các giá trị `REPLACE_...` trong `vars` bằng ID ở bước 4.

Các ID này không phải bí mật. Rồi tạo bảng:

```sh
npx wrangler d1 migrations apply discord-study-coach --remote
```

### 6. Đặt secret

Mỗi lệnh sẽ hỏi giá trị. Nếu wrangler hỏi có tạo Worker mới không, trả lời có.

```sh
npx wrangler secret put DISCORD_BOT_TOKEN
npx wrangler secret put DISCORD_PUBLIC_KEY
npx wrangler secret put DISCORD_APPLICATION_ID
npx wrangler secret put ANTHROPIC_API_KEY
```

### 7. Deploy

Nếu database đã chạy từ trước, áp migration `0002` và `0003` **trước** khi deploy. Chưa áp `0002` thì việc hàng ngày cũ làm các lượt check-in lỗi. Chưa áp `0003` thì `/reset` và lệnh reset bằng lời nhắn báo lỗi (chưa có cột `reset_at`), phần còn lại vẫn chạy.

```sh
npx wrangler d1 migrations apply discord-study-coach --remote
npx wrangler deploy
```

Ghi lại địa chỉ Worker, dạng `https://discord-study-coach.<tên-của-bạn>.workers.dev`.

### 8. Đặt Interactions Endpoint URL

Developer Portal → **General Information** → **Interactions Endpoint URL** = `https://<địa-chỉ-worker>/interactions` → **Save**. Discord gửi thử một yêu cầu; lưu được nghĩa là `DISCORD_PUBLIC_KEY` đúng.

### 9. Đăng ký slash command

Chạy một lần (và mỗi khi đổi định nghĩa lệnh). **Bản có `/reset` cần chạy lại `npm run register-commands`**, nếu không Discord chưa có lệnh `/reset`. Script đọc 3 biến môi trường, không đọc file `.env`.

PowerShell (dùng `Read-Host` để token không nằm trong lịch sử lệnh):

```powershell
$env:DISCORD_APPLICATION_ID = Read-Host "Application ID"
$env:GUILD_ID = Read-Host "Guild ID"
$env:DISCORD_BOT_TOKEN = Read-Host "Bot token"
npm run register-commands
Remove-Item Env:DISCORD_BOT_TOKEN
```

bash:

```sh
read -r DISCORD_APPLICATION_ID; read -r GUILD_ID; read -rs DISCORD_BOT_TOKEN
export DISCORD_APPLICATION_ID GUILD_ID DISCORD_BOT_TOKEN
npm run register-commands
unset DISCORD_BOT_TOKEN
```

### 10. Kiểm tra gateway

Cron mở kết nối ở lượt đầu tiên (tối đa khoảng 5 phút sau deploy). Mở `https://<địa-chỉ-worker>/status`:

| Trường | Ý nghĩa |
| --- | --- |
| `connected` | `true` là đang đọc được tin nhắn |
| `phase` | `ready` là bình thường; `disconnected` đang chờ nối lại; `halted` đã dừng |
| `lastHeartbeatAck` | Lần Discord trả lời heartbeat gần nhất (epoch ms) |
| `seq` | Số thứ tự sự kiện đã nhận |
| `reconnectCount` | Số lần phải nối lại |
| `nextAttemptAt` | Thời điểm thử nối lại kế tiếp (nếu đang chờ) |
| `halted` | `null`, hoặc mã lỗi và lý do khi bot dừng hẳn |

`/status` ai biết địa chỉ cũng đọc được; nó không chứa token hay nội dung tin.

Sau mỗi lần deploy, gateway tự nối lại (RESUME) sau khoảng 30 giây.

**Khi `halted`** (mã 401/4004: token sai; 4014: chưa bật Message Content Intent; 4010–4013: cấu hình kết nối không hợp lệ): bot không tự thử lại. Sửa nguyên nhân, rồi trong Developer Portal bấm **Reset Token** và đặt token mới bằng `npx wrangler secret put DISCORD_BOT_TOKEN`. Gateway thấy token đổi sẽ bỏ trạng thái dừng và nối lại ở lượt cron kế tiếp.

Sau đó nhắn thử trong `#trò-chuyện`. Nếu bot không ghim được bảng việc, kiểm tra quyền **Pin Messages** trong `#việc`. Xem log bằng `npx wrangler tail`.

## Chạy local

> Dùng **một app Discord riêng để thử** (bot, server hoặc kênh khác). Nếu chạy local bằng token của bot đang chạy thật, cả hai cùng nhận tin và trả lời hai lần.

1. Tự tạo file `.dev.vars` ở gốc repo (đã nằm trong `.gitignore`) chứa 4 secret ở bước 6, mỗi dòng dạng `TÊN=giá-trị`. ID thử nghiệm điền vào `vars` trong `wrangler.jsonc`, hoặc ghi đè trong `.dev.vars`.
2. Chạy:

```sh
npm run db:migrate:local   # tạo bảng trong D1 local
npm run dev                # http://localhost:8787, thử /health và /status
```

**Thử cron:** local không tự chạy cron.

```sh
npm run dev:scheduled
curl "http://localhost:8787/__scheduled?cron=*/5+*+*+*+*"
```

Mỗi lần gọi là một lượt cron theo giờ thật: gateway được nối (nên cần token), còn check-in chỉ gửi nếu bây giờ nằm trong 60 phút sau giờ hẹn.

**Thử slash command:** Discord cần địa chỉ công khai, dùng tunnel [cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/):

```sh
cloudflared tunnel --url http://localhost:8787
```

Đặt Interactions Endpoint URL của **app thử** thành `https://<địa-chỉ-tunnel>/interactions`, rồi đăng ký lệnh cho app thử như bước 9.

## Chi phí

Durable Object giữ kết nối Gateway nên **chạy liên tục 24/7** (kết nối WebSocket đi ra không ngủ đông được). Ước lượng theo bảng giá [Durable Objects](https://developers.cloudflare.com/durable-objects/platform/pricing/) xem ngày 2026-12-01; giá có thể đổi, hãy kiểm tra lại:

| Khoản | Bot dùng mỗi tháng | Có sẵn trong Workers Paid |
| --- | --- | --- |
| Thời gian chạy DO (tính theo 128 MB) | 31 × 86.400 giây × 0,128 GB ≈ **343.000 GB-s** | 400.000 GB-s (vượt: 12,50 USD / triệu GB-s) |
| Request DO | khoảng 100.000 (alarm 30 giây một lần, cron `/ensure` 288 lần/ngày, tin đến) | 1 triệu |

Vậy một bot này nằm trong mức có sẵn của Workers Paid (phí gói tối thiểu 5 USD/tháng), chiếm khoảng 86% phần thời gian chạy DO. Nếu tài khoản còn Durable Object khác chạy nhiều, phần vượt sẽ bị tính thêm. Claude API tính tiền riêng theo lượng dùng ở tài khoản Anthropic.

## Dữ liệu và riêng tư

- Bot lưu vào D1 mọi tin của người trong server `GUILD_ID` mà nó đọc được, kể cả ở kênh ngoài 4 kênh trên, và khoảng 20 tin gần nhất được gửi cho Claude làm ngữ cảnh. Không muốn vậy thì bỏ quyền View Channels của bot ở những kênh khác.
- Không có gì bị xoá tự động. "Lưu trữ" sau mỗi tuần là chép sang bảng `archive` để tìm lại bằng từ khoá.

## Giới hạn đã biết

- Cron trễ hoặc hỏng quá 60 phút so với giờ hẹn thì bỏ lượt đó, không gửi bù. Riêng câu 12:00 gửi trong 14 phút đầu (12:00, 12:05, 12:10); lỡ quá thì không gửi trong phần còn lại của giờ nghỉ trưa, lần hỏi sau là 15:00. Giờ nhắc riêng vẫn gửi khi cron chạy lại, trừ khoảng 12:00–14:00 thì chờ 14:00.
- Nếu Claude lỗi suốt cửa sổ 21:30–22:30 Chủ nhật thì tuần đó không có tóm tắt hay câu hỏi, bản trạng thái giữ nguyên (dữ liệu không mất, tuần sau lưu trữ bù). Chốt việc và hỏi tiến độ không gọi Claude.
- Chỉ **tin đầu tiên** của người được coach trong `#tóm-tắt-tuần` sau câu hỏi được tính là câu trả lời; hãy gộp mọi ý vào một tin. Tin của người còn lại không được tính.
- Tin được lưu trước khi xử lý: nếu xử lý lỗi giữa chừng, bot không tự trả lời lại tin đó.
- Gateway rớt lâu quá thời gian Discord cho RESUME thì tin nhắn trong khoảng đó không được đọc lại.
- Bot không đọc ảnh hay tệp đính kèm, và không trả lời trong luồng (thread).
- Rất hiếm: mạng lỗi sau khi Discord đã nhận tin thì lượt sau có thể gửi trùng.

## Phát triển

```sh
npm test            # Vitest trong workerd, D1 thật của miniflare, Discord và Claude giả
npm run typecheck
```

| Thư mục | Nội dung |
| --- | --- |
| `src/index.ts` | Route HTTP và cron |
| `src/jobs/` | Check-in, nhắc giờ riêng, tóm tắt tuần, bảng việc |
| `src/handlers/` | Xử lý tin nhắn từ Gateway |
| `src/gateway/` | Durable Object giữ kết nối Gateway |
| `src/discord/` | Slash command, REST, kiểm chữ ký |
| `src/ai/` | Claude API, tool calling, prompt |
| `src/logic/` | Logic thuần: lịch, nhắc hạn, xếp hạng, streak, ngữ cảnh, lưu trữ |
| `src/db/`, `migrations/` | Lớp D1 |

## License

MIT, see [LICENSE](LICENSE).
