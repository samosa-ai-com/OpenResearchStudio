-- v0.24: Project pinning and composite sort index for 100+ project scaling
ALTER TABLE projects ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
ALTER TABLE projects ADD COLUMN pinned_at TEXT;
CREATE INDEX IF NOT EXISTS idx_projects_pin_updated
    ON projects(pinned DESC, pinned_at DESC, updated_at DESC);
