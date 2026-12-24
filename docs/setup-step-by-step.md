# Step-by-step setup (Windows + PowerShell)

A short guide for people who are not technical. Open PowerShell in the repo folder. Every `<...>` is your own value; **do not paste a token, key, or real ID into a file in the repo or into a chat**. See also: [README.md](../README.md).

Prepare: Node.js 22.18 or later, a Cloudflare account, an Anthropic API key, and a Discord server you manage.

```powershell
npm install
```

## 1. Create a Discord app

1. Open https://discord.com/developers/applications → **New Application**.
2. **General Information**: copy the **Application ID** and **Public Key**.
3. **Bot** tab → **Reset Token**, copy the token (it is shown only once).
4. **Bot → Privileged Gateway Intents**: turn on **Message Content Intent**, then Save.
5. **Bot** tab: turn off **Public Bot**. If it reports *"Private application cannot have a default authorization link"*: open the **Installation** tab → **Install Link** = **None**, then go back and turn off **Public Bot**.
6. **OAuth2** tab: turn off **Requires OAuth2 Code Grant**. If it stays on, inviting the bot reports *"Integration requires code grant"*.

## 2. Invite the bot, create channels, copy 7 IDs

1. Open the following link (replace `<APPLICATION_ID>`), choose the server, **Authorize**. The permissions are already calculated (View Channels, Send Messages, Read Message History, Pin Messages, Use Application Commands):

   ```
   https://discord.com/oauth2/authorize?client_id=<APPLICATION_ID>&scope=bot+applications.commands&permissions=2251801961237504
   ```

2. Create 4 text channels: `#việc`, `#check-in`, `#trò-chuyện`, `#tóm-tắt-tuần`. If a channel is private, add the bot to each channel.
3. Discord → **User Settings → Advanced** → turn on **Developer Mode**.
4. Right-click → **Copy ID** to get the 7 IDs. Note them somewhere of your own (outside the repo):

| Name in `wrangler.jsonc` | Copy from |
| --- | --- |
| `GUILD_ID` | The server name |
| `CHANNEL_TASKS_ID` | `#việc` |
| `CHANNEL_CHECKIN_ID` | `#check-in` |
| `CHANNEL_CHAT_ID` | `#trò-chuyện` |
| `CHANNEL_WEEKLY_ID` | `#tóm-tắt-tuần` |
| `COACHEE_USER_ID` | The coachee (tasks, check-ins, and streak belong to this person) |
| `OWNER_USER_ID` | The other person |

## 3. Log in to Cloudflare and create the database

```powershell
npx wrangler login
npx wrangler d1 create discord-study-coach
```

If wrangler asks whether to add it to the config automatically, answer **No**.

Open `wrangler.jsonc`:

- replace `database_id` (currently `0000...`) with the id you just received; keep `binding` as `DB`;
- replace the 7 `REPLACE_...` values in `vars` with the 7 IDs from step 2.

These IDs are not secrets. Then create the tables:

```powershell
npx wrangler d1 migrations apply discord-study-coach --remote
```

## 4. Choose a Cloudflare plan

> **NOT VERIFIED.** This is an estimate and has not been tried on a real Free plan.

- The **Free plan may be enough**: SQLite Durable Objects on Free include 13,000 GB-s/day, and the bot uses about 11,059 GB-s/day (about 85%). The Free plan also limits CPU to 10 ms per run, which may not be enough on some runs.
- **Workers Paid**: minimum 5 USD/month, definitely enough (see the Cost section in the README).

## 5. Load the 4 secrets

```powershell
npx wrangler secret put DISCORD_BOT_TOKEN
npx wrangler secret put DISCORD_PUBLIC_KEY
npx wrangler secret put DISCORD_APPLICATION_ID
npx wrangler secret put ANTHROPIC_API_KEY
```

If wrangler asks whether to create a new Worker, answer yes. Each command shows **"Enter a secret value"**; only then paste the value and press Enter.

> ⚠️ **WARNING, a common mistake.** Type only the **name** (such as `DISCORD_BOT_TOKEN`) in the command. If you type the **value** (token/key) where the NAME belongs, the secret name becomes that key and it is **exposed in `secret list`**.
>
> How to fix it if that happens:
> 1. `npx wrangler delete` (deletes the Worker and its secrets).
> 2. `npx wrangler deploy` again (step 6) and load the 4 secrets the correct way.
> 3. Treat the exposed key as burned: **Reset Token** on Discord, create a **new Anthropic API key** (and delete the old key).

Check that you get exactly the 4 names above and no unexpected name:

```powershell
npx wrangler secret list
```

## 6. Deploy and set the Interactions Endpoint URL

If the database is already running, apply migrations `0002` and `0003` **before** you deploy. Without `0002`, check-in runs fail; without `0003`, `/reset` fails.

```powershell
npx wrangler d1 migrations apply discord-study-coach --remote
npx wrangler deploy
```

Note the Worker URL, in the form `https://discord-study-coach.<your-name>.workers.dev`.

Developer Portal → **General Information** → **Interactions Endpoint URL** = `https://<worker-url>/interactions` → **Save**.

- If the save succeeds, `DISCORD_PUBLIC_KEY` is correct.
- The error *"could not be verified"* is usually a wrong Public Key: run `npx wrangler secret put DISCORD_PUBLIC_KEY` again with the correct value (check **Public Key** under General Information), then Save again.

## 7. Register slash commands

The script reads 3 environment variables: `DISCORD_APPLICATION_ID`, `GUILD_ID`, `DISCORD_BOT_TOKEN`.

On Windows, a hyphen pasted into `Read-Host` is often changed, and PowerShell then reports that it does not recognize the value. Use `[Console]::ReadLine()` instead:

```powershell
$env:DISCORD_APPLICATION_ID = "<APPLICATION_ID>"
$env:GUILD_ID = "<GUILD_ID>"
$env:DISCORD_BOT_TOKEN = [Console]::ReadLine()
```

Paste the token, press Enter, then clear the screen and run:

```powershell
cls
npm run register-commands
Remove-Item Env:DISCORD_BOT_TOKEN
```

On success the script prints the registered command names. A build that includes `/reset` must run this step again, or Discord will not have the `/reset` command.

> Note: if you **Reset Token** on Discord, the old token in the Worker stops working. You must run `npx wrangler secret put DISCORD_BOT_TOKEN` again with the new token.

## 8. Check

1. Wait at most 5 minutes after deploy (cron opens the gateway connection on the first run).
2. Open `https://<worker-url>/status`: you need `connected` = `true` and `phase` = `ready`.
3. Send a test message in `#trò-chuyện`; the bot should reply.

If something is wrong, see the "Check the gateway" section in the README (what `halted` means, and how to view logs with `npx wrangler tail`).
