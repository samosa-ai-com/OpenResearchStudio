-- Attach optional visual brief path to human approval gates
ALTER TABLE gates ADD COLUMN brief_path TEXT NOT NULL DEFAULT '';
