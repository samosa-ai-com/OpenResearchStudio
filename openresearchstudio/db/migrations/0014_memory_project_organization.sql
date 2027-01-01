-- 0014_memory_project_organization.sql
-- Indexes for fast per-project and general/lab-wide Second-Brain Memory queries.
CREATE INDEX IF NOT EXISTS idx_memory_entries_project_scope
  ON memory_entries(project_id, scope, status);
CREATE INDEX IF NOT EXISTS idx_memory_entries_scope_status
  ON memory_entries(scope, status, updated_at);
