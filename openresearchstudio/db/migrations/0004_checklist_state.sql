-- Persist per-project reporting checklist completion & notes.

CREATE TABLE IF NOT EXISTS project_checklist_items (
    project_id TEXT NOT NULL,
    checklist_id TEXT NOT NULL,
    item_id TEXT NOT NULL,
    checked INTEGER NOT NULL DEFAULT 0,
    note TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL,
    PRIMARY KEY (project_id, checklist_id, item_id),
    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_project_checklist_items_project
    ON project_checklist_items(project_id, checklist_id);
