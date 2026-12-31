-- Universal human-in-the-loop action requests (anti-bot portals, credentialed downloads,
-- paywalled PDFs, missing API keys/secrets, local files, physical tasks, or decisions).

CREATE TABLE IF NOT EXISTS human_requests (
    id                 TEXT PRIMARY KEY,
    project_id         TEXT REFERENCES projects(id) ON DELETE CASCADE,
    kind               TEXT NOT NULL,            -- 'dataset_download' | 'paper_or_pdf' | 'file_upload' | 'decision_or_input' | 'credential_or_secret' | 'manual_action'
    title              TEXT NOT NULL,
    reason             TEXT NOT NULL DEFAULT '',
    instructions       TEXT NOT NULL DEFAULT '',
    target_url         TEXT NOT NULL DEFAULT '',
    expected_artifact  TEXT NOT NULL DEFAULT '',
    destination_hint   TEXT NOT NULL DEFAULT '',
    privacy_tier       TEXT NOT NULL DEFAULT 'public',
    priority           TEXT NOT NULL DEFAULT 'blocking', -- 'blocking' | 'high' | 'normal' | 'low'
    status             TEXT NOT NULL DEFAULT 'open',     -- 'open' | 'fulfilled' | 'dismissed'
    requested_by       TEXT NOT NULL DEFAULT 'lead-researcher',
    response_text      TEXT NOT NULL DEFAULT '',
    response_artifact  TEXT NOT NULL DEFAULT '',
    response_meta_json TEXT NOT NULL DEFAULT '{}',
    created_at         TEXT NOT NULL,
    updated_at         TEXT NOT NULL,
    resolved_at        TEXT
);

CREATE INDEX IF NOT EXISTS idx_human_requests_status_created ON human_requests(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_human_requests_project_status ON human_requests(project_id, status);
