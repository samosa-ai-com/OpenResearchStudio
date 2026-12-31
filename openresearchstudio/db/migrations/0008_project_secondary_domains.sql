-- v0.18: Optional secondary subject packs for interdisciplinary research projects
ALTER TABLE projects ADD COLUMN secondary_domain_packs_json TEXT NOT NULL DEFAULT '[]';
