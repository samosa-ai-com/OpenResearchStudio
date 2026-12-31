-- Persistent human alert acknowledgements / dismissals with fingerprint tracking
-- so acknowledged alerts stay quiet until a genuinely new condition appears.

CREATE TABLE IF NOT EXISTS alert_acknowledgements (
    alert_kind      TEXT NOT NULL,
    entity_id       TEXT NOT NULL,
    fingerprint     TEXT NOT NULL DEFAULT '',
    note            TEXT NOT NULL DEFAULT '',
    acknowledged_by TEXT NOT NULL DEFAULT 'human',
    acknowledged_at TEXT NOT NULL,
    PRIMARY KEY (alert_kind, entity_id)
);

CREATE INDEX IF NOT EXISTS idx_alert_ack_kind_at
    ON alert_acknowledgements(alert_kind, acknowledged_at DESC);
