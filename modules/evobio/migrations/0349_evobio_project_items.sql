-- EvoBioRadar V9.0: papers, Google Scholar alerts, PI works & datasets linked to research projects.
CREATE TABLE IF NOT EXISTS evobio_project_items (
  id text PRIMARY KEY,
  project_id text NOT NULL REFERENCES evobio_research_projects(id) ON DELETE CASCADE,
  item_key text NOT NULL,
  item_kind text NOT NULL DEFAULT 'paper',
  title text NOT NULL,
  url text,
  source_name text,
  role text NOT NULL DEFAULT 'evidence',
  takeaway text,
  added_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, item_key)
);
