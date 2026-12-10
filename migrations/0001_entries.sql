CREATE TABLE IF NOT EXISTS entries (
  seq BIGSERIAL PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,
  worker_value TEXT NOT NULL,
  worker_kind TEXT NOT NULL,
  po TEXT NOT NULL,
  action TEXT NOT NULL,
  server_time TIMESTAMPTZ NOT NULL,
  timestamp_iso TEXT NOT NULL,
  chicago_time TEXT NOT NULL,
  user_agent TEXT NOT NULL
);
