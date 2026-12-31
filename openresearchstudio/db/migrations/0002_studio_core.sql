-- OpenResearchStudio core research workspace tables (D1-D10, BD1-BD8)

CREATE TABLE IF NOT EXISTS projects (
    id                 TEXT PRIMARY KEY,
    slug               TEXT NOT NULL UNIQUE,
    name               TEXT NOT NULL,
    description        TEXT NOT NULL DEFAULT '',
    domain_pack        TEXT NOT NULL DEFAULT 'biomedical-engineering',
    deliverable_type   TEXT NOT NULL DEFAULT 'paper',
    current_phase      TEXT NOT NULL DEFAULT 'init',
    workflow_status    TEXT NOT NULL DEFAULT 'active',
    target_journal_id  TEXT,
    reporting_standard TEXT,
    root_path          TEXT NOT NULL,
    git_branch         TEXT NOT NULL DEFAULT 'main',
    created_at         TEXT NOT NULL,
    updated_at         TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS datasets (
    id               TEXT PRIMARY KEY,
    name             TEXT NOT NULL,
    source_kind      TEXT NOT NULL,          -- 'local_upload' | 'external_url' | 'linked_path'
    source_ref       TEXT NOT NULL DEFAULT '',
    storage_mode     TEXT NOT NULL,          -- 'managed' | 'linked'
    local_path       TEXT NOT NULL,
    privacy_tier     TEXT NOT NULL,          -- 'public' | 'deidentified' | 'restricted-phi'
    sha256_root      TEXT NOT NULL,
    size_bytes       INTEGER NOT NULL DEFAULT 0,
    file_count       INTEGER NOT NULL DEFAULT 0,
    schema_json      TEXT NOT NULL DEFAULT '{}',
    phi_findings_json TEXT NOT NULL DEFAULT '[]',
    attestation_sig  TEXT,                   -- HMAC signature proving human upload or verified ingest
    ingested_by      TEXT NOT NULL DEFAULT 'human',
    created_at       TEXT NOT NULL,
    updated_at       TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS project_datasets (
    project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    dataset_id  TEXT NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
    role        TEXT NOT NULL DEFAULT 'primary',   -- 'primary' | 'validation' | 'pilot' | 'reference'
    notes       TEXT NOT NULL DEFAULT '',
    attached_at TEXT NOT NULL,
    PRIMARY KEY (project_id, dataset_id)
);

CREATE TABLE IF NOT EXISTS gates (
    id                   TEXT PRIMARY KEY,
    project_id           TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    gate_key             TEXT NOT NULL,            -- gate_1_direction .. gate_5_presubmission
    status               TEXT NOT NULL DEFAULT 'locked',  -- 'locked' | 'pending' | 'approved' | 'rejected' | 'revision_requested'
    required_artifacts   TEXT NOT NULL DEFAULT '[]',
    missing_checks_json  TEXT NOT NULL DEFAULT '[]',
    summary              TEXT NOT NULL DEFAULT '',
    reviewer_note        TEXT NOT NULL DEFAULT '',
    decided_by           TEXT,
    decided_at           TEXT,
    attestation_id       TEXT,
    updated_at           TEXT NOT NULL,
    UNIQUE(project_id, gate_key)
);

CREATE TABLE IF NOT EXISTS attestations (
    id             TEXT PRIMARY KEY,
    project_id     TEXT REFERENCES projects(id) ON DELETE CASCADE,
    action_type    TEXT NOT NULL,            -- 'gate_decision' | 'dataset_upload' | 'memory_promote' | 'pivot_decision'
    subject_id     TEXT NOT NULL,
    actor          TEXT NOT NULL,
    payload_json   TEXT NOT NULL,
    signature_hmac TEXT NOT NULL,
    key_fp         TEXT NOT NULL,
    created_at     TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS human_ai_tasks (
    id             TEXT PRIMARY KEY,
    project_id     TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    title          TEXT NOT NULL,
    description    TEXT NOT NULL DEFAULT '',
    owner          TEXT NOT NULL,            -- 'human' | 'ai' | 'joint'
    phase          TEXT NOT NULL DEFAULT 'init',
    category       TEXT NOT NULL DEFAULT 'general',  -- 'hardware' | 'irb' | 'recruitment' | 'software' | 'stats' | 'writing'
    status         TEXT NOT NULL DEFAULT 'pending',  -- 'pending' | 'in_progress' | 'blocked' | 'done'
    checklist_json TEXT NOT NULL DEFAULT '[]',
    updated_at     TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS protocol_revisions (
    id                TEXT PRIMARY KEY,
    project_id        TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    revision_type     TEXT NOT NULL,         -- 'sop' | 'deviation' | 'pivot' | 'journal_migration'
    impact_class      TEXT NOT NULL DEFAULT 'Class B',  -- 'Class A' | 'Class B' | 'Class C'
    title             TEXT NOT NULL,
    rationale         TEXT NOT NULL DEFAULT '',
    options_json      TEXT NOT NULL DEFAULT '[]',
    chosen_option     TEXT,
    prior_git_commit  TEXT,
    status            TEXT NOT NULL DEFAULT 'proposed',  -- 'proposed' | 'approved' | 'rejected'
    created_at        TEXT NOT NULL,
    decided_at        TEXT
);

CREATE TABLE IF NOT EXISTS collection_batches (
    id                 TEXT PRIMARY KEY,
    project_id         TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    dataset_id         TEXT REFERENCES datasets(id) ON DELETE SET NULL,
    batch_label        TEXT NOT NULL,
    record_count       INTEGER NOT NULL DEFAULT 0,
    qc_status          TEXT NOT NULL DEFAULT 'pending',  -- 'pass' | 'warn' | 'fail' | 'pending'
    metrics_json       TEXT NOT NULL DEFAULT '{}',
    anomalies_json     TEXT NOT NULL DEFAULT '[]',
    advice_markdown    TEXT NOT NULL DEFAULT '',
    created_at         TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS papers (
    id                 TEXT PRIMARY KEY,
    sha256             TEXT UNIQUE,
    doi                TEXT,
    pmid               TEXT,
    arxiv_id           TEXT,
    title              TEXT NOT NULL,
    authors_json       TEXT NOT NULL DEFAULT '[]',
    year               INTEGER,
    venue              TEXT NOT NULL DEFAULT '',
    abstract           TEXT NOT NULL DEFAULT '',
    source_db          TEXT NOT NULL DEFAULT 'manual',
    verified_source    TEXT,
    is_retracted       INTEGER NOT NULL DEFAULT 0,
    oa_pdf_url         TEXT,
    local_file_path    TEXT,
    file_ext           TEXT,
    size_bytes         INTEGER NOT NULL DEFAULT 0,
    created_at         TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_papers_doi ON papers(doi);
CREATE INDEX IF NOT EXISTS idx_papers_pmid ON papers(pmid);
CREATE INDEX IF NOT EXISTS idx_papers_arxiv ON papers(arxiv_id);

CREATE TABLE IF NOT EXISTS project_papers (
    project_id     TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    paper_id       TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
    purpose        TEXT NOT NULL DEFAULT 'background',   -- 'core-cited' | 'protocol-advisory' | 'background' | 'excluded'
    reading_status TEXT NOT NULL DEFAULT 'unread',       -- 'unread' | 'skimmed' | 'read'
    citation_key   TEXT,
    symlink_path   TEXT,
    notes          TEXT NOT NULL DEFAULT '',
    added_at       TEXT NOT NULL,
    PRIMARY KEY (project_id, paper_id)
);

CREATE TABLE IF NOT EXISTS paywall_queue (
    id              TEXT PRIMARY KEY,
    project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    paper_id        TEXT REFERENCES papers(id) ON DELETE SET NULL,
    title           TEXT NOT NULL,
    authors_json    TEXT NOT NULL DEFAULT '[]',
    doi             TEXT,
    publisher_url   TEXT NOT NULL,
    abstract        TEXT NOT NULL DEFAULT '',
    rationale       TEXT NOT NULL DEFAULT '',
    priority        INTEGER NOT NULL DEFAULT 2,   -- 1=high, 2=medium, 3=low
    status          TEXT NOT NULL DEFAULT 'queued', -- 'queued' | 'opened' | 'resolved' | 'skipped'
    batch_num       INTEGER,
    created_at      TEXT NOT NULL,
    resolved_at     TEXT
);

CREATE TABLE IF NOT EXISTS template_queue (
    id            TEXT PRIMARY KEY,
    project_id    TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    journal_id    TEXT NOT NULL,
    journal_name  TEXT NOT NULL,
    official_url  TEXT NOT NULL,
    expected_ext  TEXT NOT NULL DEFAULT '.zip/.cls/.docx',
    status        TEXT NOT NULL DEFAULT 'queued',  -- 'queued' | 'uploaded' | 'bundled'
    uploaded_path TEXT,
    notes         TEXT NOT NULL DEFAULT '',
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS comments (
    id                 TEXT PRIMARY KEY,
    project_id         TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    artifact_path      TEXT NOT NULL,
    artifact_kind      TEXT NOT NULL,          -- 'text' | 'pdf' | 'image' | 'table' | 'media' | 'metadata'
    anchor_json        TEXT NOT NULL DEFAULT '{}',
    artifact_sha256    TEXT NOT NULL DEFAULT '',
    author_role        TEXT NOT NULL DEFAULT 'human',
    body               TEXT NOT NULL,
    severity           TEXT NOT NULL DEFAULT 'note',  -- 'note' | 'suggestion' | 'blocker'
    status             TEXT NOT NULL DEFAULT 'open',  -- 'open' | 'resolved'
    created_at         TEXT NOT NULL,
    updated_at         TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_comments_project_status ON comments(project_id, status);

CREATE TABLE IF NOT EXISTS comment_replies (
    id          TEXT PRIMARY KEY,
    comment_id  TEXT NOT NULL REFERENCES comments(id) ON DELETE CASCADE,
    author_role TEXT NOT NULL DEFAULT 'human',
    body        TEXT NOT NULL,
    created_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS artifacts (
    id           TEXT PRIMARY KEY,
    project_id   TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    phase        TEXT NOT NULL,
    rel_path     TEXT NOT NULL,
    kind         TEXT NOT NULL,
    sha256       TEXT NOT NULL DEFAULT '',
    summary      TEXT NOT NULL DEFAULT '',
    created_at   TEXT NOT NULL,
    updated_at   TEXT NOT NULL,
    UNIQUE(project_id, rel_path)
);

CREATE TABLE IF NOT EXISTS provenance_snapshots (
    id              TEXT PRIMARY KEY,
    project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    trigger         TEXT NOT NULL,
    root_hash       TEXT NOT NULL,
    git_commit_sha  TEXT,
    file_count      INTEGER NOT NULL DEFAULT 0,
    dir_count       INTEGER NOT NULL DEFAULT 0,
    bytes_hashed    INTEGER NOT NULL DEFAULT 0,
    manifest_json   TEXT NOT NULL DEFAULT '[]',
    note            TEXT NOT NULL DEFAULT '',
    created_at      TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS analysis_runs (
    id               TEXT PRIMARY KEY,
    project_id       TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    run_label        TEXT NOT NULL,
    script_path      TEXT NOT NULL,
    params_json      TEXT NOT NULL DEFAULT '{}',
    seed             INTEGER,
    git_commit_sha   TEXT,
    dataset_sha256   TEXT,
    env_snapshot     TEXT NOT NULL DEFAULT '',
    output_dir       TEXT NOT NULL,
    metrics_json     TEXT NOT NULL DEFAULT '{}',
    wall_time_s      REAL NOT NULL DEFAULT 0.0,
    status           TEXT NOT NULL DEFAULT 'completed',
    created_at       TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS figures (
    id             TEXT PRIMARY KEY,
    project_id     TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    figure_label   TEXT NOT NULL,
    rel_path       TEXT NOT NULL,
    source_script  TEXT NOT NULL DEFAULT '',
    source_data    TEXT NOT NULL DEFAULT '[]',
    caption        TEXT NOT NULL DEFAULT '',
    sha256         TEXT NOT NULL DEFAULT '',
    created_at     TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS skills (
    id             TEXT PRIMARY KEY,
    name           TEXT NOT NULL,
    description    TEXT NOT NULL DEFAULT '',
    domain         TEXT NOT NULL DEFAULT 'general',
    phase          TEXT NOT NULL DEFAULT 'any',
    category       TEXT NOT NULL DEFAULT 'domain',    -- 'process' | 'domain' | 'writing' | 'persona' | 'lab'
    rigidity       TEXT NOT NULL DEFAULT 'flexible',  -- 'rigid' | 'flexible' | 'hybrid'
    origin         TEXT NOT NULL DEFAULT 'builtin',   -- 'project_overlay' | 'lab_overlay' | 'domain_pack' | 'builtin'
    project_id     TEXT,
    source_repo    TEXT NOT NULL DEFAULT '',
    license        TEXT NOT NULL DEFAULT 'MIT',
    audit_status   TEXT NOT NULL DEFAULT 'pending',   -- 'verified' | 'patched' | 'quarantined' | 'pending'
    audit_notes    TEXT NOT NULL DEFAULT '',
    file_path      TEXT NOT NULL,
    sha256         TEXT NOT NULL DEFAULT '',
    precedence     INTEGER NOT NULL DEFAULT 10,       -- 100=project, 50=lab, 30=domain_pack, 10=builtin
    enabled        INTEGER NOT NULL DEFAULT 1,
    updated_at     TEXT NOT NULL
);

CREATE VIRTUAL TABLE IF NOT EXISTS skills_fts USING fts5(
    id UNINDEXED,
    name,
    description,
    domain,
    phase,
    category
);

CREATE TABLE IF NOT EXISTS memory_entries (
    id             TEXT PRIMARY KEY,
    scope          TEXT NOT NULL,            -- 'project' | 'lab'
    project_id     TEXT REFERENCES projects(id) ON DELETE CASCADE,
    category       TEXT NOT NULL,            -- 'lab_context' | 'lessons_learned' | 'preferences' | 'study_summaries'
    title          TEXT NOT NULL,
    lesson         TEXT NOT NULL,
    applies_when   TEXT NOT NULL DEFAULT '',
    tags_json      TEXT NOT NULL DEFAULT '[]',
    status         TEXT NOT NULL DEFAULT 'active',  -- 'active' | 'proposed' | 'archived'
    markdown_path  TEXT NOT NULL,
    created_by     TEXT NOT NULL DEFAULT 'human',
    created_at     TEXT NOT NULL,
    updated_at     TEXT NOT NULL
);

CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(
    id UNINDEXED,
    title,
    lesson,
    applies_when,
    category,
    tags_text
);

CREATE TABLE IF NOT EXISTS review_packets (
    id             TEXT PRIMARY KEY,
    project_id     TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    round_num      INTEGER NOT NULL DEFAULT 1,
    status         TEXT NOT NULL DEFAULT 'open',    -- 'open' | 'completed' | 'archived'
    roles_json     TEXT NOT NULL DEFAULT '[]',
    created_at     TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS review_reports (
    id             TEXT PRIMARY KEY,
    packet_id      TEXT NOT NULL REFERENCES review_packets(id) ON DELETE CASCADE,
    project_id     TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    reviewer_role  TEXT NOT NULL,
    verdict        TEXT NOT NULL,            -- 'accept' | 'minor_revision' | 'major_revision' | 'reject'
    findings_json  TEXT NOT NULL DEFAULT '[]',
    summary        TEXT NOT NULL DEFAULT '',
    submitted_by   TEXT NOT NULL DEFAULT 'reviewer',
    created_at     TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS air_presets (
    id             TEXT PRIMARY KEY,
    label          TEXT NOT NULL,
    tier           TEXT NOT NULL,            -- 'byok' | 'local-only' | 'zdr' | 'hipaa-baa'
    base_url       TEXT NOT NULL DEFAULT '',
    notes          TEXT NOT NULL DEFAULT '',
    enabled        INTEGER NOT NULL DEFAULT 1,
    created_at     TEXT NOT NULL
);
