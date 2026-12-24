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
- **Plain messages** from the coachee (Vietnamese or English, with or without diacritics): "reset", "bắt đầu lại", "làm lại từ đầu", "start over" and similar reset at once. A doubtful message ("làm lại", "reset bài tập", "xoá hết") makes the bot ask once, "Xoá sổ N việc đang mở và làm lại từ đầu?" ("Clear the N open tasks and start over?"). The next message in that channel decides: "ừ", "có", "ok", "yes" resets; "không", "thôi", "no" keeps everything; anything else drops the question and is answered as a normal message. The question lapses after 10 minutes. If nothing is open, a doubtful message is left to the normal chat.
- **Reply**: a fixed Vietnamese line, no AI call: "Đã xoá sổ N việc cũ. Hôm nay có việc gì?" ("Cleared N old tasks. What is there to do today?"). While a sick or crisis pause is active the question is replaced by "Có việc mới thì báo." ("Tell me if there is new work.").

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

## Setup (you run this yourself)

A short Windows + PowerShell walkthrough: [docs/setup-step-by-step.md](docs/setup-step-by-step.md).

Every command that touches a real account (`wrangler login`, `wrangler d1 create`, `wrangler d1 migrations apply --remote`, `wrangler secret put`, `wrangler deploy`, registering slash commands) **is yours to run**. Do not paste a token or API key into a file in the repo, into a chat with an AI, or into a commit.

You need: Node.js 22.18 or later, a Cloudflare account on the Workers Paid plan, an Anthropic API key, and a Discord server you manage.

```sh
npm install
npm test
npm run typecheck
```

### 1. Create a Discord app

Open the [Discord Developer Portal](https://discord.com/developers/applications) → **New Application**.

1. **General Information**: copy the **Application ID** and **Public Key**.
2. **Bot**: click **Reset Token** and copy the token (it is shown only once).
3. **Bot → Privileged Gateway Intents**: turn on **Message Content Intent** (required; otherwise the bot cannot read message content). **Server Members** and **Presence** do not need to be on.
4. If only you should be able to invite the bot: on the **Installation** tab set **Install Link** to **None**, then on the **Bot** tab turn off **Public Bot**.

### 2. Invite the bot to the server

The bot needs these permissions:

| Permission | Why |
| --- | --- |
| View Channels | See the 4 channels |
| Send Messages | Send messages |
| Read Message History | Edit and pin the task board |
| Pin Messages | Pin the task board. Discord split this permission out of **Manage Messages**; Manage Messages alone cannot pin, so the bot does not need Manage Messages |
| Use Application Commands | Slash commands |

Open the following link (replace `APPLICATION_ID`), choose the server, then **Authorize**:

```
https://discord.com/oauth2/authorize?client_id=APPLICATION_ID&scope=bot+applications.commands&permissions=2251801961237504
```

### 3. Create 4 channels

Create 4 text channels: `#việc`, `#check-in`, `#trò-chuyện`, `#tóm-tắt-tuần`. All 3 members can see them. If a channel is private, add the bot (or the bot's role) to each channel.

### 4. Copy the IDs

Discord → **User Settings → Advanced** → turn on **Developer Mode**. Then right-click and choose **Copy ID** (Server ID, Channel ID, User ID):

| Variable | Copy from |
| --- | --- |
| `GUILD_ID` | The server name |
| `CHANNEL_TASKS_ID` | `#việc` |
| `CHANNEL_CHECKIN_ID` | `#check-in` |
| `CHANNEL_CHAT_ID` | `#trò-chuyện` |
| `CHANNEL_WEEKLY_ID` | `#tóm-tắt-tuần` |
| `COACHEE_USER_ID` | The coachee (tasks, check-ins, and streak belong to this person) |
| `OWNER_USER_ID` | The other person |

### 5. Create the D1 database and fill in the config

```sh
npx wrangler login
npx wrangler d1 create discord-study-coach
```

Open [wrangler.jsonc](wrangler.jsonc):

- replace `database_id` with the id you just received (if wrangler offers to add a new binding, decline and edit the existing one by hand; the binding must be named `DB`);
- replace the `REPLACE_...` values in `vars` with the IDs from step 4.

These IDs are not secrets. Then create the tables:

```sh
npx wrangler d1 migrations apply discord-study-coach --remote
```

### 6. Set secrets

Each command will ask for the value. If wrangler asks whether to create a new Worker, answer yes.

```sh
npx wrangler secret put DISCORD_BOT_TOKEN
npx wrangler secret put DISCORD_PUBLIC_KEY
npx wrangler secret put DISCORD_APPLICATION_ID
npx wrangler secret put ANTHROPIC_API_KEY
```

### 7. Deploy

If the database is already running, apply migrations `0002` and `0003` **before** you deploy. Without `0002`, old daily tasks make check-in runs fail. Without `0003`, `/reset` and a reset by message report an error (the `reset_at` column is missing); the rest still runs.

```sh
npx wrangler d1 migrations apply discord-study-coach --remote
npx wrangler deploy
```

Note the Worker URL, in the form `https://discord-study-coach.<your-name>.workers.dev`.

### 8. Set the Interactions Endpoint URL

Developer Portal → **General Information** → **Interactions Endpoint URL** = `https://<worker-url>/interactions` → **Save**. Discord sends a test request; if the save succeeds, `DISCORD_PUBLIC_KEY` is correct.

### 9. Register slash commands

Run this once (and again whenever a command definition changes). **A build that includes `/reset` needs `npm run register-commands` run again**, or Discord will not have the `/reset` command. The script reads 3 environment variables and does not read a `.env` file.

PowerShell (use `Read-Host` so the token does not stay in command history):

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

### 10. Check the gateway

Cron opens the connection on the first run (at most about 5 minutes after deploy). Open `https://<worker-url>/status`:

| Field | Meaning |
| --- | --- |
| `connected` | `true` means messages can be read |
| `phase` | `ready` is normal; `disconnected` is waiting to reconnect; `halted` has stopped |
| `lastHeartbeatAck` | Last time Discord answered a heartbeat (epoch ms) |
| `seq` | Sequence number of the last event received |
| `reconnectCount` | How many times it had to reconnect |
| `nextAttemptAt` | Next reconnect attempt (if waiting) |
| `halted` | `null`, or the error code and reason when the bot has stopped for good |

Anyone who knows the `/status` URL can read it; it contains no token and no message content.

After each deploy, the gateway reconnects on its own (RESUME) after about 30 seconds.

**When `halted`** (code 401/4004: wrong token; 4014: Message Content Intent is off; 4010–4013: invalid connection config): the bot does not retry on its own. Fix the cause, then in the Developer Portal click **Reset Token** and set the new token with `npx wrangler secret put DISCORD_BOT_TOKEN`. When the gateway sees the token change, it leaves the halted state and reconnects on the next cron run.

Then send a test message in `#trò-chuyện`. If the bot cannot pin the task board, check the **Pin Messages** permission in `#việc`. View logs with `npx wrangler tail`.

## Run locally

> Use **a separate Discord app for testing** (a different bot, server, or channels). If you run locally with the token of the live bot, both receive messages and reply twice.

1. Create a `.dev.vars` file at the repo root yourself (it is already in `.gitignore`) with the 4 secrets from step 6, one per line as `NAME=value`. Put test IDs in `vars` in `wrangler.jsonc`, or override them in `.dev.vars`.
2. Run:

```sh
npm run db:migrate:local   # create tables in local D1
npm run dev                # http://localhost:8787, try /health and /status
```

**Trying cron:** local does not run cron on its own.

```sh
npm run dev:scheduled
curl "http://localhost:8787/__scheduled?cron=*/5+*+*+*+*"
```

Each call is one cron run on the real clock: the gateway is connected (so a token is required), and a check-in is sent only if now is within 60 minutes after the scheduled time.

**Trying slash commands:** Discord needs a public URL; use a [cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/) tunnel:

```sh
cloudflared tunnel --url http://localhost:8787
```

Set the **test app** Interactions Endpoint URL to `https://<tunnel-url>/interactions`, then register commands for the test app as in step 9.

## Cost

The Durable Object holds the Gateway connection, so it **runs continuously 24/7** (an outbound WebSocket connection cannot hibernate). Estimates follow the [Durable Objects](https://developers.cloudflare.com/durable-objects/platform/pricing/) pricing page as of 2026-12-01; prices can change, so check again:

| Item | Bot usage per month | Included in Workers Paid |
| --- | --- | --- |
| DO duration (billed at 128 MB) | 31 × 86,400 seconds × 0.128 GB ≈ **343,000 GB-s** | 400,000 GB-s (overage: 12.50 USD / million GB-s) |
| DO requests | about 100,000 (alarm every 30 seconds, cron `/ensure` 288 times/day, incoming messages) | 1 million |

So this one bot fits in the Workers Paid allowance (minimum plan fee 5 USD/month) and uses about 86% of the included DO duration. If the account has other Durable Objects that run a lot, overage is billed extra. The Claude API is billed separately by usage on the Anthropic account.

## Data and privacy

- The bot stores in D1 every message it can read from people on the `GUILD_ID` server, including channels outside the 4 above, and about the 20 most recent messages are sent to Claude as context. If you do not want that, remove the bot's View Channels permission on the other channels.
- Nothing is deleted automatically. "Archive" after each week copies into the `archive` table so it can be searched by keyword.

## Known limits

- If cron is late or broken for more than 60 minutes past the scheduled time, that run is skipped and not sent later. The 12:00 question is sent only in the first 14 minutes (12:00, 12:05, 12:10); if that window is missed, it is not sent during the rest of the lunch quiet window, and the next question is at 15:00. Per-task reminder times still send when cron runs again, except 12:00–14:00, which waits until 14:00.
- If Claude fails for the whole Sunday 21:30–22:30 window, that week has no summary or question, and the state document stays as it was (data is not lost; the next week archives the backlog). Day lock and progress questions do not call Claude.
- Only the coachee's **first message** in `#tóm-tắt-tuần` after the question counts as the answer; put every point in one message. Messages from the other person do not count.
- A message is stored before it is handled: if handling fails part-way, the bot does not reply to that message again on its own.
- If the Gateway stays down longer than Discord allows RESUME, messages from that gap are not read again.
- The bot does not read images or attachments, and does not reply in threads.
- Very rarely: if the network fails after Discord has already accepted a message, the next run may send a duplicate.

## Development

```sh
npm test            # Vitest in workerd, real miniflare D1, fake Discord and Claude
npm run typecheck
```

| Directory | Contents |
| --- | --- |
| `src/index.ts` | HTTP routes and cron |
| `src/jobs/` | Check-in, per-task reminders, weekly summary, task board |
| `src/handlers/` | Gateway message handling |
| `src/gateway/` | Durable Object that holds the Gateway connection |
| `src/discord/` | Slash commands, REST, signature checks |
| `src/ai/` | Claude API, tool calling, prompts |
| `src/logic/` | Pure logic: schedule, deadline reminders, ranking, streak, context, archive |
| `src/db/`, `migrations/` | D1 layer |

## License

MIT, see [LICENSE](LICENSE).
