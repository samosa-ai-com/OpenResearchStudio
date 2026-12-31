-- Closed-vocabulary anonymous app-usage telemetry state and bounded local queue.
CREATE TABLE IF NOT EXISTS telemetry_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  install_id TEXT,
  install_token TEXT,
  region TEXT,
  server_enabled INTEGER NOT NULL DEFAULT 1,
  sample_rate REAL NOT NULL DEFAULT 1.0,
  paused_until_ms INTEGER,
  token_dead_version TEXT,
  registered_at TEXT,
  last_flush_at TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS telemetry_queue (
  event_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  ts_ms INTEGER NOT NULL,
  session_id TEXT NOT NULL,
  props_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent')),
  created_at TEXT NOT NULL,
  sent_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_telemetry_queue_status_ts
  ON telemetry_queue (status, ts_ms);

INSERT OR IGNORE INTO telemetry_state (id, server_enabled, sample_rate, updated_at)
VALUES (1, 1, 1.0, '1970-01-01T00:00:00.000Z');
