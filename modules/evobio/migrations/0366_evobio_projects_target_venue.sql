ALTER TABLE evobio_research_projects
  ADD COLUMN IF NOT EXISTS target_venue text;
