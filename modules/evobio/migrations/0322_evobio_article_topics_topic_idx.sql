-- Online index for time-windowed topic queries.
CREATE INDEX CONCURRENTLY IF NOT EXISTS evobio_article_topics_topic_idx
  ON evobio_article_topics (topic_slug, observed_at DESC);
