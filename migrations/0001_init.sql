-- Quy ước:
--   * Mốc thời gian: chuỗi UTC ISO 8601 dạng YYYY-MM-DDTHH:MM:SS.sssZ (so sánh được bằng chuỗi).
--   * Ngày local (theo TIMEZONE): chuỗi YYYY-MM-DD.
--   * Boolean: INTEGER 0/1.

CREATE TABLE tasks (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  title                TEXT    NOT NULL CHECK (length(trim(title)) > 0),
  notes                TEXT,
  due_date             TEXT    CHECK (due_date IS NULL OR due_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  estimate_minutes     INTEGER CHECK (estimate_minutes IS NULL OR (typeof(estimate_minutes) = 'integer' AND estimate_minutes > 0)),
  complexity           INTEGER CHECK (complexity IS NULL OR complexity IN (1, 2, 3)),
  status               TEXT    NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done')),
  created_at           TEXT    NOT NULL,
  done_at              TEXT,
  -- Ngày local lúc hoàn thành, dùng cho streak (SQLite không đổi được múi giờ có DST).
  done_date            TEXT    CHECK (done_date IS NULL OR done_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  remind_at            TEXT,
  remind_sent_at       TEXT,
  due_eve_reminded     INTEGER NOT NULL DEFAULT 0 CHECK (due_eve_reminded IN (0, 1)),
  due_morning_reminded INTEGER NOT NULL DEFAULT 0 CHECK (due_morning_reminded IN (0, 1)),
  overdue_nudged       INTEGER NOT NULL DEFAULT 0 CHECK (overdue_nudged IN (0, 1))
);

CREATE INDEX tasks_status_due ON tasks (status, due_date);
CREATE INDEX tasks_done_date ON tasks (done_date) WHERE done_date IS NOT NULL;
CREATE INDEX tasks_pending_reminder ON tasks (remind_at)
  WHERE status = 'open' AND remind_at IS NOT NULL AND remind_sent_at IS NULL;

CREATE TABLE checkins (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  local_date TEXT NOT NULL CHECK (local_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  kind       TEXT NOT NULL CHECK (kind IN ('morning', 'evening', 'free')),
  content    TEXT NOT NULL,
  author_id  TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX checkins_date ON checkins (local_date);
CREATE INDEX checkins_author_date ON checkins (author_id, local_date);

CREATE TABLE messages (
  id         TEXT    PRIMARY KEY, -- Discord message id
  channel_id TEXT    NOT NULL,
  author_id  TEXT    NOT NULL,
  is_bot     INTEGER NOT NULL DEFAULT 0 CHECK (is_bot IN (0, 1)),
  content    TEXT    NOT NULL,
  created_at TEXT    NOT NULL
);

CREATE INDEX messages_created ON messages (created_at);
CREATE INDEX messages_channel_created ON messages (channel_id, created_at);

-- Bản "trạng thái hiện tại": chỉ thêm dòng mới; version lớn nhất là bản hiện hành.
CREATE TABLE state_doc (
  version    INTEGER PRIMARY KEY AUTOINCREMENT,
  content    TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- Kho lưu trữ: không bao giờ xoá.
CREATE TABLE archive (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  content    TEXT NOT NULL,
  tags       TEXT NOT NULL DEFAULT '', -- các tag cách nhau bằng dấu cách
  created_at TEXT NOT NULL
);

-- remove_diacritics 2 bỏ dấu tiếng Việt, nhưng "đ" không phải chữ có dấu tách được
-- nên trigger đổi đ/Đ thành d trước khi đánh chỉ mục (db layer làm tương tự cho từ khoá).
-- rowid của archive_fts = archive.id; nội dung gốc luôn đọc từ bảng archive.
CREATE VIRTUAL TABLE archive_fts USING fts5 (
  content,
  tags,
  tokenize = 'unicode61 remove_diacritics 2'
);

CREATE TRIGGER archive_after_insert AFTER INSERT ON archive BEGIN
  INSERT INTO archive_fts (rowid, content, tags)
  VALUES (
    new.id,
    replace(replace(new.content, 'đ', 'd'), 'Đ', 'd'),
    replace(replace(new.tags, 'đ', 'd'), 'Đ', 'd')
  );
END;

CREATE TRIGGER archive_after_update AFTER UPDATE ON archive BEGIN
  DELETE FROM archive_fts WHERE rowid = old.id;
  INSERT INTO archive_fts (rowid, content, tags)
  VALUES (
    new.id,
    replace(replace(new.content, 'đ', 'd'), 'Đ', 'd'),
    replace(replace(new.tags, 'đ', 'd'), 'Đ', 'd')
  );
END;

CREATE TRIGGER archive_no_delete BEFORE DELETE ON archive BEGIN
  SELECT RAISE(ABORT, 'archive rows must never be deleted');
END;

CREATE TABLE settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Chống gửi trùng khi cron chạy lại.
CREATE TABLE job_runs (
  job_key TEXT NOT NULL UNIQUE,
  ran_at  TEXT NOT NULL
);

CREATE TABLE weekly_summaries (
  week_start TEXT PRIMARY KEY CHECK (week_start GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  content    TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- Câu hỏi đang chờ trả lời, ví dụ "tuần sau giữ lại gì?".
CREATE TABLE pending_questions (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  kind        TEXT NOT NULL,  -- ví dụ 'weekly_keep'
  ref_key     TEXT NOT NULL,  -- khoá chống hỏi trùng, ví dụ week_start
  channel_id  TEXT NOT NULL,
  message_id  TEXT,           -- id tin nhắn câu hỏi trên Discord
  asked_at    TEXT NOT NULL,
  expires_at  TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'answered', 'expired')),
  answer      TEXT,
  resolved_at TEXT,
  UNIQUE (kind, ref_key)
);

CREATE INDEX pending_questions_open ON pending_questions (status, kind);
