ALTER TABLE evobio_research_projects
  ADD COLUMN IF NOT EXISTS review_items jsonb NOT NULL DEFAULT '[]'::jsonb;
