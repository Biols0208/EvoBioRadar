ALTER TABLE evobio_research_projects
  ADD COLUMN IF NOT EXISTS current_version text;
