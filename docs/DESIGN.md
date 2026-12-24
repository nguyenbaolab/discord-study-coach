# Design

- Cloudflare: the Worker receives slash commands over HTTP Interactions. One Durable Object holds the Discord Gateway connection (outbound WebSocket, heartbeat, resume, reconnect on an alarm) so the bot can read ordinary messages. discord.js does not run on Workers, so the client is written by hand. Cron Triggers drive check-in, deadline reminders, and the weekly summary. D1 stores the data. TypeScript.
- AI: Claude API over fetch. `claude-haiku-5-5` for chat and rewriting the current-state document. `claude-sonnet-5-5` only for the Sunday summary. Natural chat uses Haiku tool calling to add, list, and complete tasks, set reminder times, and search the archive. The bot speaks Vietnamese.
- Channels: `#việc` (pinned task board, updated by the bot), `#check-in` (day lock at 09:00, progress questions, deadline reminders, streak), `#trò-chuyện` (free chat), `#tóm-tắt-tuần`. Every channel is shared; all 3 members can see them.
- How it is used: ordinary messages are the main path. Slash commands are the fallback, do not call AI, and still run if the gateway drops: `/task add`, `/task done`, `/task list`, `/task next`, `/streak`, `/reset`.
- Schedule (`Europe/Helsinki`, including daylight saving time, every day including weekends): 09:00 day lock for the day (replaces the 08:00 morning check-in; `WEEKDAY_MORNING_CHECKIN` and `WEEKEND_MORNING_CHECKIN`). 12:00, 15:00, 18:00 progress questions from templates, no AI call. 21:00 progress question combined with the evening check-in (streak, deadline reminders). Weekly summary Sunday 21:30. Lunch quiet window 12:00–14:00: the bot does not send extra automatic messages; the 12:00 question has a 14-minute window to retry if the send fails or cron is late, and is not sent after 12:14; other reminders that fall in this window move to 14:00 and the bot states the new time. If she writes, the bot still replies. Standing daily tasks: "Vẽ", "Học tiếng Phần"; from 2027-01-06 also "Bài trên trường công". Each title has only one open row per day; an unfinished row from an earlier day is closed and is not stacked. A later cron run does not insert duplicates. A task just committed with a finish time is asked about again on the next progress question.
- Sick or crisis pause: while a pause is active, every scheduled send stops (day lock, progress questions, deadline reminders, per-task reminders, weekly summary, and automatic board refresh). Replies to incoming messages still go out. A sick pause lasts until the next local midnight, for the rest of that day, and moves every open deadline that is today or earlier to tomorrow. A crisis pause lasts 24 hours from the report and leaves deadlines alone. Unsent per-task reminders that fall inside the pause move to the same local time on the first day after the pause ends. A later sick report does not shorten an active crisis pause and does not move deadlines during it.
- Deadline reminders: remind 1 day before the deadline in the 21:00 message, and again in the 09:00 day-lock message on the due date. An overdue task is reminded only ONCE, in the 21:00 message. Per-task reminder times ("nhắc lúc 15:00" / "remind at 15:00"); cron runs every 5 minutes, except during the lunch quiet window, which waits until 14:00.
- Streak / score by local days with a check-in or a completed task.
- Context for an AI call: only unfinished tasks, check-ins from the last 14 days, a short "current state" document (what she is focusing on, habits, goals), and about 20 recent messages. On Sunday after the summary, the bot asks "Tuần sau giữ lại gì?" ("What should we keep for next week?") and rewrites the state document; if nobody answers, it keeps unfinished tasks and the main points. The rest goes to the archive (nothing is deleted) and can be searched by keyword (FTS5) through a tool.
- Bot voice: serious, direct, short, like a manager assigning work and checking progress. No suggesting rest, no empty praise; acknowledge only when work is actually done. If something is not done, ask why, split it, and lock a task and a finish time. No sarcasm, no insults. If she reports being sick, move deadlines. If she talks about a mental-health crisis, drop the manager voice and reply with care.
- The bot coaches one person (`COACHEE_USER_ID`): tasks, check-ins, and streak belong to her. Messages from the other person still enter context.
- Keys are read only from Cloudflare secrets; the user sets them with `wrangler secret put` and deploys themselves.
- Outside the MVP: Pomodoro, Google Calendar.

# Additions (decision 2026-12-01)

The two sections below take precedence where they differ from the text above.

## Deadline reminder messages do not use AI

- Deadline reminder messages (1 day before, morning of the due date, per-task reminder time, overdue) use ready-made Vietnamese templates and do not call AI.
- Only the weekly summary, chat, and rewriting the state document call Claude. The 09:00 day lock, progress questions, and deadline reminders use templates and do not call AI.
- The 5-minute cron only reads D1 and does not call AI when there is nothing to send.

## Next-task suggestions

- Each task has an estimated duration (`estimate_minutes`) and a complexity of 1-3 (`complexity`).
- A pure ranking function (no AI call) uses deadline urgency against the time needed, and complexity against the time of day (hard work in the morning, small work when little time is left).
- The bot locks the day's main work at 09:00 from a template, with no AI call. When asked "làm gì tiếp?" ("what next?"), Haiku restates the ranking function's order.
- There is `/task next` (no AI).
- When a task is added in chat, Haiku estimates the 2 fields if she does not say them, and she can correct them; `/task add` has 2 optional parameters.

# Reset (decision 2026-12-20)

Takes precedence over the sections above where they differ.

- **Meaning**: she asks to start over. Every open task is set aside and she is treated as having none open. Nothing is deleted: the task row gets `status = 'reset'` and `reset_at` (migration `0003`). Done tasks, streak, check-ins, the weekly summaries, the archive and tasks already closed as `expired` are untouched.
- **Two paths**: `/reset` resets at once. A plain message from the coachee is classified by a pure function (`src/logic/reset.ts`), before the model is called: a clear command ("reset", "bắt đầu lại", "làm lại từ đầu", "start over", with or without diacritics, plus filler words) resets at once; a doubtful one ("làm lại", "reset bài tập", "xoá hết") asks once if anything is open. The pending question lives in `settings` (`reset_pending`: channel and expiry, 10 minutes). Her next message in that channel settles it: a yes resets, a no keeps everything, anything else drops the question and goes to the normal chat. A negation ("không reset", "don't want to start over") or a long message is never a reset. Messages from the owner never reset.
- **Reply**: a fixed template, no model call. "Đã xoá sổ N việc cũ. Hôm nay có việc gì?" ("Cleared N old tasks. What is there to do today?") (nothing open: "Không có việc nào đang mở. ..." / "There is no open task. ..."). While a sick or crisis pause is active the question becomes "Có việc mới thì báo." ("Tell me if there is new work.") so the bot does not push for work.
- **Why nothing else needed changing**: reminders, progress questions, the day lock, the board, the weekly summary, `/task list`, `/task next`, suggestions and the AI context all read `status = 'open'`, so reset rows drop out by themselves. Lookup by id (`findTasks`, `/task done #id`) refuses a reset row. A reminder time attached to a reset task is never sent; the row keeps its `remind_at` as history.
- **Also forgotten at reset**: the committed task (`progress_commitment`) and a waiting "yesterday not done" question for today.
- **Daily tasks**: reset marks today's standing tasks as made (`standing-made:<date>:<slug>`), so cron does not recreate them that local day, even if she resets before the first 09:00 run. The next local date has its own keys and gets its rows as usual. Rows she adds by hand after the reset stay.
- **Pause**: untouched. A reminder held by the pause is cancelled together with its task.
- **AI context**: for 14 days after a reset the context carries a short note that older tasks and plans in the state document, check-ins and messages no longer apply (`last_reset` setting).
