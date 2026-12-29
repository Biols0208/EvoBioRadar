-- Online index for OpenAlex topic baseline sync scheduling.
CREATE INDEX CONCURRENTLY IF NOT EXISTS evobio_topic_baselines_synced_idx
  ON evobio_topic_baselines (synced_at DESC);
