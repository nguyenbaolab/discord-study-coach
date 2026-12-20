# Cài đặt từng bước (Windows + PowerShell)

Hướng dẫn ngắn cho người không rành kỹ thuật. Mở PowerShell trong thư mục repo. Mọi chỗ `<...>` là giá trị của bạn; **không dán token, key hay ID thật vào file trong repo hay vào chat**. Tham khảo thêm: [README.md](../README.md).

Chuẩn bị: Node.js 22.18 trở lên, tài khoản Cloudflare, API key Anthropic, một server Discord bạn quản lý.

```powershell
npm install
```

## 1. Tạo app Discord

1. Vào https://discord.com/developers/applications → **New Application**.
2. **General Information**: chép **Application ID** và **Public Key**.
3. Tab **Bot** → **Reset Token**, chép token (chỉ hiện một lần).
4. Tab **Bot → Privileged Gateway Intents**: bật **Message Content Intent**, rồi Save.
5. Tab **Bot**: tắt **Public Bot**. Nếu báo *"Private application cannot have a default authorization link"*: vào tab **Installation** → **Install Link** = **None**, rồi quay lại tắt **Public Bot**.
6. Tab **OAuth2**: tắt **Requires OAuth2 Code Grant**. Nếu để bật, lúc mời bot sẽ báo *"Integration requires code grant"*.

## 2. Mời bot, tạo kênh, lấy 7 ID

1. Mở link sau (thay `<APPLICATION_ID>`), chọn server, **Authorize**. Quyền đã tính sẵn (View Channels, Send Messages, Read Message History, Pin Messages, Use Application Commands):

   ```
   https://discord.com/oauth2/authorize?client_id=<APPLICATION_ID>&scope=bot+applications.commands&permissions=2251801961237504
   ```

2. Tạo 4 kênh chữ: `#việc`, `#check-in`, `#trò-chuyện`, `#tóm-tắt-tuần`. Kênh riêng tư thì thêm bot vào từng kênh.
3. Discord → **User Settings → Advanced** → bật **Developer Mode**.
4. Chuột phải → **Copy ID** để lấy 7 ID. Ghi tạm vào chỗ riêng của bạn (ngoài repo):

| Tên trong `wrangler.jsonc` | Lấy từ |
| --- | --- |
| `GUILD_ID` | Tên server |
| `CHANNEL_TASKS_ID` | `#việc` |
| `CHANNEL_CHECKIN_ID` | `#check-in` |
| `CHANNEL_CHAT_ID` | `#trò-chuyện` |
| `CHANNEL_WEEKLY_ID` | `#tóm-tắt-tuần` |
| `COACHEE_USER_ID` | Người được coach (việc, check-in, streak là của người này) |
| `OWNER_USER_ID` | Người còn lại |

## 3. Đăng nhập Cloudflare, tạo database

```powershell
npx wrangler login
npx wrangler d1 create discord-study-coach
```

Nếu wrangler hỏi có tự thêm vào cấu hình không, trả lời **No**.

Mở `wrangler.jsonc`:

- thay `database_id` (đang là `0000...`) bằng id vừa nhận; giữ nguyên `binding` là `DB`;
- thay 7 giá trị `REPLACE_...` trong `vars` bằng 7 ID ở bước 2.

Các ID này không phải bí mật. Rồi tạo bảng:

```powershell
npx wrangler d1 migrations apply discord-study-coach --remote
```

## 4. Chọn gói Cloudflare

> **CHƯA KIỂM CHỨNG.** Đây là ước lượng, chưa thử trên gói Free thật.

- Gói **Free có thể đủ**: Durable Object SQLite ở gói Free có 13.000 GB-s/ngày, bot dùng khoảng 11.059 GB-s/ngày (khoảng 85%). Nhưng gói Free giới hạn CPU 10 ms mỗi lần chạy, có thể không đủ ở một số lượt.
- **Workers Paid**: tối thiểu 5 USD/tháng, chắc chắn đủ (xem mục Chi phí trong README).

## 5. Nạp 4 secret

```powershell
npx wrangler secret put DISCORD_BOT_TOKEN
npx wrangler secret put DISCORD_PUBLIC_KEY
npx wrangler secret put DISCORD_APPLICATION_ID
npx wrangler secret put ANTHROPIC_API_KEY
```

Nếu wrangler hỏi có tạo Worker mới không, trả lời có. Mỗi lệnh sẽ hiện dòng **"Enter a secret value"**; chỉ lúc đó mới dán giá trị rồi Enter.

> ⚠️ **CẢNH BÁO lỗi thường gặp.** Chỉ gõ **tên** (như `DISCORD_BOT_TOKEN`) trong lệnh. Nếu bạn gõ **giá trị** (token/key) vào chỗ TÊN, tên secret sẽ thành chính cái key đó và bị **lộ trong `secret list`**.
>
> Cách sửa nếu lỡ:
> 1. `npx wrangler delete` (xoá Worker, kéo theo secret).
> 2. `npx wrangler deploy` lại (bước 6) và nạp lại 4 secret đúng cách.
> 3. Coi key đã lộ là hỏng: **Reset Token** ở Discord, tạo **API key Anthropic mới** (và xoá key cũ).

Kiểm tra, phải ra đúng 4 tên ở trên và không tên nào lạ:

```powershell
npx wrangler secret list
```

## 6. Deploy và đặt Interactions Endpoint URL

Nếu database đã chạy từ trước, áp migration `0002` và `0003` **trước** khi deploy. Chưa áp `0002` thì lượt check-in lỗi; chưa áp `0003` thì `/reset` lỗi.

```powershell
npx wrangler d1 migrations apply discord-study-coach --remote
npx wrangler deploy
```

Ghi lại địa chỉ Worker, dạng `https://discord-study-coach.<tên-của-bạn>.workers.dev`.

Developer Portal → **General Information** → **Interactions Endpoint URL** = `https://<địa-chỉ-worker>/interactions` → **Save**.

- Lưu được nghĩa là `DISCORD_PUBLIC_KEY` đúng.
- Lỗi *"could not be verified"* thường do Public Key sai: chạy lại `npx wrangler secret put DISCORD_PUBLIC_KEY` với giá trị đúng (xem lại chỗ **Public Key** ở General Information), rồi Save lại.

## 7. Đăng ký lệnh slash

Script đọc 3 biến môi trường: `DISCORD_APPLICATION_ID`, `GUILD_ID`, `DISCORD_BOT_TOKEN`.

Trên Windows, ký tự gạch ngang khi dán vào `Read-Host` hay bị đổi, khiến PowerShell báo không nhận. Dùng `[Console]::ReadLine()` thay thế:

```powershell
$env:DISCORD_APPLICATION_ID = "<APPLICATION_ID>"
$env:GUILD_ID = "<GUILD_ID>"
$env:DISCORD_BOT_TOKEN = [Console]::ReadLine()
```

Dán token vào, nhấn Enter, rồi xoá màn hình và chạy:

```powershell
cls
npm run register-commands
Remove-Item Env:DISCORD_BOT_TOKEN
```

Thành công sẽ in `Đã đăng ký: ...`. Bản có `/reset` bắt buộc chạy lại bước này, nếu không Discord chưa có lệnh `/reset`.

> Lưu ý: nếu bạn **Reset Token** ở Discord, token cũ trong Worker hết hiệu lực. Phải chạy lại `npx wrangler secret put DISCORD_BOT_TOKEN` với token mới.

## 8. Kiểm tra

1. Chờ tối đa 5 phút sau deploy (cron mở kết nối gateway ở lượt đầu).
2. Mở `https://<địa-chỉ-worker>/status`: cần `connected` = `true` và `phase` = `ready`.
3. Nhắn thử trong `#trò-chuyện`; bot sẽ trả lời.

Không ổn thì xem mục "Kiểm tra gateway" trong README (ý nghĩa `halted`, cách xem log bằng `npx wrangler tail`).
