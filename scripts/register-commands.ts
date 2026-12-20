// Đăng ký slash command vào một guild (ghi đè toàn bộ guild command của app).
// Người dùng tự chạy, với 3 biến môi trường đã đặt trong shell:
//   DISCORD_APPLICATION_ID, GUILD_ID, DISCORD_BOT_TOKEN
//   node scripts/register-commands.ts        (Node >= 22.18, hoặc: npx tsx scripts/register-commands.ts)
// Script không đọc file .env và không in token.
// Registers every command in COMMANDS (src/discord/commands.ts), /reset included, so run it
// again after updating to a version that adds a command.
import { COMMANDS } from "../src/discord/commands.ts";

// tsconfig của Worker không có kiểu Node, nên khai báo phần cần dùng.
declare const process: { env: Record<string, string | undefined>; exitCode?: number };

async function main(): Promise<void> {
  const {
    DISCORD_APPLICATION_ID: applicationId = "",
    GUILD_ID: guildId = "",
    DISCORD_BOT_TOKEN: token = "",
  } = process.env;

  const invalid = [
    !/^\d+$/.test(applicationId) && "DISCORD_APPLICATION_ID (dãy số)",
    !/^\d+$/.test(guildId) && "GUILD_ID (dãy số)",
    !token && "DISCORD_BOT_TOKEN",
  ].filter(Boolean);
  if (invalid.length > 0) {
    console.error(`Thiếu hoặc sai biến môi trường: ${invalid.join(", ")}`);
    process.exitCode = 1;
    return;
  }

  const response = await fetch(
    `https://discord.com/api/v10/applications/${applicationId}/guilds/${guildId}/commands`,
    {
      method: "PUT",
      headers: {
        Authorization: `Bot ${token}`,
        "Content-Type": "application/json",
        "User-Agent": "DiscordBot (discord-study-coach, 0.1.0)",
      },
      body: JSON.stringify(COMMANDS),
    },
  );
  if (!response.ok) {
    console.error(`Đăng ký thất bại: ${response.status} ${await response.text()}`);
    process.exitCode = 1;
    return;
  }
  console.log(`Đã đăng ký: ${COMMANDS.map((command) => `/${command.name}`).join(", ")}`);
}

await main();
