ALTER TABLE evobio_research_projects
  ADD COLUMN IF NOT EXISTS runbook_entries jsonb NOT NULL DEFAULT '[]'::jsonb;
