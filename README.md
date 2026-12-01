# discord-study-coach

Discord server riêng cho 3 thành viên (2 người + 1 bot AI) để quản lý việc học và làm việc. Chi tiết đang được bàn.

## Phát triển

Cần Node.js 22.12 trở lên.

```sh
npm install
npm test                  # Vitest, D1 thật trong miniflare
npm run typecheck
npm run db:migrate:local  # tạo bảng trong D1 local
npm run dev               # wrangler dev
```

Thiết kế: [docs/DESIGN.md](docs/DESIGN.md).
