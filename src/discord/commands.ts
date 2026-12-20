// Định nghĩa slash command (đăng ký theo guild). File này được scripts/register-commands.ts
// nạp thẳng bằng Node, nên không import gì lúc chạy.

export const OptionType = { SUB_COMMAND: 1, STRING: 3, INTEGER: 4 } as const;

export const TITLE_MAX_LENGTH = 200;

export interface CommandOption {
  type: number;
  name: string;
  description: string;
  required?: boolean;
  autocomplete?: boolean;
  max_length?: number;
  choices?: { name: string; value: string | number }[];
  options?: CommandOption[];
}

export interface CommandDefinition {
  /** 1 = CHAT_INPUT. */
  type: 1;
  name: string;
  description: string;
  options?: CommandOption[];
}

export const COMMANDS: CommandDefinition[] = [
  {
    type: 1,
    name: "task",
    description: "Quản lý việc cần làm",
    options: [
      {
        type: OptionType.SUB_COMMAND,
        name: "add",
        description: "Thêm một việc mới",
        options: [
          {
            type: OptionType.STRING,
            name: "title",
            description: "Việc cần làm",
            required: true,
            max_length: TITLE_MAX_LENGTH,
          },
          {
            type: OptionType.STRING,
            name: "due",
            description: "Hạn: YYYY-MM-DD, hôm nay, mai, thứ 6, chủ nhật…",
            max_length: 30,
          },
          {
            type: OptionType.STRING,
            name: "remind",
            description: "Giờ nhắc HH:MM (vào ngày hạn; không có hạn thì lần tới gần nhất)",
            max_length: 10,
          },
          {
            type: OptionType.STRING,
            name: "estimate",
            description: "Thời gian ước tính: số phút, 30p, 2h, 1h30",
            max_length: 20,
          },
          {
            type: OptionType.INTEGER,
            name: "complexity",
            description: "Độ khó",
            choices: [
              { name: "1 - dễ", value: 1 },
              { name: "2 - vừa", value: 2 },
              { name: "3 - khó", value: 3 },
            ],
          },
        ],
      },
      {
        type: OptionType.SUB_COMMAND,
        name: "done",
        description: "Đánh dấu một việc đã xong",
        options: [
          {
            type: OptionType.STRING,
            name: "task",
            description: "Số hoặc tên việc",
            required: true,
            autocomplete: true,
            max_length: TITLE_MAX_LENGTH,
          },
        ],
      },
      { type: OptionType.SUB_COMMAND, name: "list", description: "Xem các việc chưa xong" },
      { type: OptionType.SUB_COMMAND, name: "next", description: "Gợi ý việc nên làm tiếp" },
    ],
  },
  { type: 1, name: "streak", description: "Xem chuỗi ngày học liên tiếp" },
  {
    type: 1,
    name: "reset",
    description: "Xoá sổ mọi việc đang mở và làm lại từ đầu (việc đã xong giữ nguyên)",
  },
];
