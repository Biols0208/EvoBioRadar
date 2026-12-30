ALTER TABLE evobio_research_projects
  ADD COLUMN IF NOT EXISTS archived_at timestamptz;
