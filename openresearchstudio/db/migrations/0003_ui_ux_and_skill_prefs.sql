-- UI/UX enhancements, skill language metadata & persistent user preferences

ALTER TABLE skills ADD COLUMN language TEXT NOT NULL DEFAULT 'en';

CREATE INDEX IF NOT EXISTS idx_skills_language_enabled ON skills(language, enabled);

CREATE TABLE IF NOT EXISTS skill_preferences (
    skill_id   TEXT PRIMARY KEY,
    enabled    INTEGER NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS studio_preferences (
    key        TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
