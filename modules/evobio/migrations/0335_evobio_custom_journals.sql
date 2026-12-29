-- EvoBioRadar V6.0: user-added custom journals tracked alongside core sources.
CREATE TABLE IF NOT EXISTS evobio_custom_journals (
  id         text PRIMARY KEY,
  source_id  text NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  name       text NOT NULL,
  issn       text,
  feed_url   text,
  mode       text NOT NULL,
  tier       text NOT NULL DEFAULT 'T1_5',
  created_at timestamptz NOT NULL DEFAULT now()
);
