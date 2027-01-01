-- v0.25: Tracked read-only workspace external artifact symlinks (results, figures, src, notes, briefs, scratch)
CREATE TABLE IF NOT EXISTS project_workspace_links (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    rel_path TEXT NOT NULL,
    target_path TEXT NOT NULL,
    target_kind TEXT NOT NULL CHECK(target_kind IN ('file', 'dir')),
    sha256_root TEXT NOT NULL DEFAULT '',
    size_bytes INTEGER NOT NULL DEFAULT 0,
    file_count INTEGER NOT NULL DEFAULT 0,
    phi_high_count INTEGER NOT NULL DEFAULT 0,
    phi_findings_json TEXT NOT NULL DEFAULT '[]',
    description TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT 'lead-researcher',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(project_id, rel_path)
);

CREATE INDEX IF NOT EXISTS idx_workspace_links_project
    ON project_workspace_links(project_id, rel_path);
