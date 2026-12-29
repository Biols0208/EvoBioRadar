CREATE TABLE IF NOT EXISTS evobio_data_resources (
  id text PRIMARY KEY,
  article_id text REFERENCES articles(id) ON DELETE SET NULL,
  accession text,
  repository text NOT NULL,
  resource_type text NOT NULL,
  title text NOT NULL,
  organism text,
  taxon_group text NOT NULL DEFAULT 'other',
  url text NOT NULL,
  summary text,
  relevance_note text,
  published_at timestamptz,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
