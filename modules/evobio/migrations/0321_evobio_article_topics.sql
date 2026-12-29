-- EvoBioRadar V3.0: mapping from independent studies to research topics (multi-topic allowed).
CREATE TABLE IF NOT EXISTS evobio_article_topics (
  article_id      text NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
  topic_slug      text NOT NULL REFERENCES evobio_research_topics(slug) ON DELETE CASCADE,
  confidence      double precision NOT NULL DEFAULT 1,
  author_team_key text NOT NULL DEFAULT 'unknown',
  taxon_group     text NOT NULL DEFAULT 'other',
  observed_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (article_id, topic_slug)
);
