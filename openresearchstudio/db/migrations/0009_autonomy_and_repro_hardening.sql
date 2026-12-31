-- v0.23: Human-authorized gate autonomy policy and SQLite reproducibility DAG columns
ALTER TABLE projects ADD COLUMN autonomy_mode TEXT NOT NULL DEFAULT 'supervised';
ALTER TABLE projects ADD COLUMN delegated_gates_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE projects ADD COLUMN autonomy_attestation_id TEXT;
ALTER TABLE analysis_runs ADD COLUMN script_sha256 TEXT NOT NULL DEFAULT '';
ALTER TABLE analysis_runs ADD COLUMN depends_on_json TEXT NOT NULL DEFAULT '[]';
