-- EvoBioRadar V9.0: user-defined research projects & grant tracking workspace.
CREATE TABLE IF NOT EXISTS evobio_research_projects (
  id text PRIMARY KEY,
  title text NOT NULL,
  kind text NOT NULL DEFAULT 'grant',
  status text NOT NULL DEFAULT 'active',
  scientific_goal text,
  hypothesis text,
  key_methods text,
  deadline text,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
