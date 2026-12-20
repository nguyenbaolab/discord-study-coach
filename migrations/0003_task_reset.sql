-- Open tasks can be set aside with a reset. Nothing is deleted: the row keeps its data,
-- gets status 'reset', and records when the reset happened.
-- SQLite cannot change a CHECK constraint in place, so the table is rebuilt (as in 0002).

CREATE TABLE tasks_v3 (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  title                TEXT    NOT NULL CHECK (length(trim(title)) > 0),
  notes                TEXT,
  due_date             TEXT    CHECK (due_date IS NULL OR due_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  estimate_minutes     INTEGER CHECK (estimate_minutes IS NULL OR (typeof(estimate_minutes) = 'integer' AND estimate_minutes > 0)),
  complexity           INTEGER CHECK (complexity IS NULL OR complexity IN (1, 2, 3)),
  status               TEXT    NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'expired', 'reset')),
  created_at           TEXT    NOT NULL,
  done_at              TEXT,
  done_date            TEXT    CHECK (done_date IS NULL OR done_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  remind_at            TEXT,
  remind_sent_at       TEXT,
  due_eve_reminded     INTEGER NOT NULL DEFAULT 0 CHECK (due_eve_reminded IN (0, 1)),
  due_morning_reminded INTEGER NOT NULL DEFAULT 0 CHECK (due_morning_reminded IN (0, 1)),
  overdue_nudged       INTEGER NOT NULL DEFAULT 0 CHECK (overdue_nudged IN (0, 1)),
  -- UTC ISO moment the task was reset; set only when status = 'reset'.
  reset_at             TEXT
);

INSERT INTO tasks_v3 (
  id, title, notes, due_date, estimate_minutes, complexity, status,
  created_at, done_at, done_date, remind_at, remind_sent_at,
  due_eve_reminded, due_morning_reminded, overdue_nudged
)
SELECT
  id, title, notes, due_date, estimate_minutes, complexity, status,
  created_at, done_at, done_date, remind_at, remind_sent_at,
  due_eve_reminded, due_morning_reminded, overdue_nudged
FROM tasks;

DROP TABLE tasks;

ALTER TABLE tasks_v3 RENAME TO tasks;

CREATE INDEX tasks_status_due ON tasks (status, due_date);
CREATE INDEX tasks_done_date ON tasks (done_date) WHERE done_date IS NOT NULL;
CREATE INDEX tasks_pending_reminder ON tasks (remind_at)
  WHERE status = 'open' AND remind_at IS NOT NULL AND remind_sent_at IS NULL;
