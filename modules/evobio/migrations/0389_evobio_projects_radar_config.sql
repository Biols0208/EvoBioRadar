ALTER TABLE evobio_research_projects
  ADD COLUMN IF NOT EXISTS radar_config jsonb NOT NULL DEFAULT '{}'::jsonb;
