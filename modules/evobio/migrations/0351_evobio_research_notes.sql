-- EvoBioRadar V9.0: standalone reading notes, ideas, grant outlines and experiment memos.
CREATE TABLE IF NOT EXISTS evobio_research_notes (
  id text PRIMARY KEY,
  project_id text REFERENCES evobio_research_projects(id) ON DELETE SET NULL,
  article_id text,
  article_title text,
  note_type text NOT NULL DEFAULT 'idea',
  title text NOT NULL,
  content text NOT NULL,
  tags text[] NOT NULL DEFAULT '{}',
  pinned boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
