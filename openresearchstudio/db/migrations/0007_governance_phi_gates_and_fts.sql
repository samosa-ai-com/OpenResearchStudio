-- v0.11 & v0.12: PHI governance, calibrated rigor modes, auditor waivers, paper full-text FTS5, and figure/citekey indexes.

ALTER TABLE projects ADD COLUMN rigor_mode TEXT NOT NULL DEFAULT 'standard';

ALTER TABLE datasets ADD COLUMN phi_attestation_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE datasets ADD COLUMN column_tags_json TEXT NOT NULL DEFAULT '{}';

ALTER TABLE machines ADD COLUMN clearance_tier TEXT NOT NULL DEFAULT 'cloud';

ALTER TABLE papers ADD COLUMN is_oa INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS dataset_phi_reviews (
    dataset_id   TEXT NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
    finding_hash TEXT NOT NULL,
    decision     TEXT NOT NULL, -- 'dismissed_fp' | 'confirmed_phi' | 'remediated'
    note         TEXT NOT NULL DEFAULT '',
    decided_by   TEXT NOT NULL DEFAULT 'human',
    decided_at   TEXT NOT NULL,
    PRIMARY KEY (dataset_id, finding_hash)
);

CREATE TABLE IF NOT EXISTS auditor_waivers (
    id           TEXT PRIMARY KEY,
    project_id   TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    auditor_name TEXT NOT NULL,
    finding_hash TEXT NOT NULL,
    rationale    TEXT NOT NULL,
    waived_by    TEXT NOT NULL DEFAULT 'human',
    created_at   TEXT NOT NULL,
    UNIQUE(project_id, auditor_name, finding_hash)
);

CREATE TABLE IF NOT EXISTS paper_fulltext (
    paper_id       TEXT PRIMARY KEY REFERENCES papers(id) ON DELETE CASCADE,
    extracted_text TEXT NOT NULL DEFAULT '',
    extracted_at   TEXT NOT NULL
);

CREATE VIRTUAL TABLE IF NOT EXISTS papers_fts USING fts5(
    paper_id UNINDEXED,
    title,
    abstract,
    full_text,
    authors,
    venue,
    tokenize='porter unicode61'
);

CREATE INDEX IF NOT EXISTS idx_project_papers_citekey
    ON project_papers(project_id, citation_key);

CREATE UNIQUE INDEX IF NOT EXISTS idx_figures_project_path
    ON figures(project_id, rel_path);
