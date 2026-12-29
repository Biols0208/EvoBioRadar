CREATE TABLE IF NOT EXISTS evobio_research_relevance (
  article_id text PRIMARY KEY REFERENCES articles(id) ON DELETE CASCADE,
  relevance_score int NOT NULL,
  scientific_score int,
  strategy text NOT NULL,
  matched_topics text[] NOT NULL DEFAULT '{}',
  cross_domain_bridge text,
  connection_note text,
  profile_version text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
