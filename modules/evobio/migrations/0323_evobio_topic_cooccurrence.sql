-- EvoBioRadar V3.0: pairwise topic co-occurrence edges for research hotspot networks.
CREATE TABLE IF NOT EXISTS evobio_topic_cooccurrence (
  topic_a            text NOT NULL REFERENCES evobio_research_topics(slug) ON DELETE CASCADE,
  topic_b            text NOT NULL REFERENCES evobio_research_topics(slug) ON DELETE CASCADE,
  weight_30d         integer NOT NULL DEFAULT 0,
  weight_90d         integer NOT NULL DEFAULT 0,
  weight_365d        integer NOT NULL DEFAULT 0,
  shared_taxa        text[] NOT NULL DEFAULT '{}',
  sample_article_ids text[] NOT NULL DEFAULT '{}',
  updated_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (topic_a, topic_b)
);
