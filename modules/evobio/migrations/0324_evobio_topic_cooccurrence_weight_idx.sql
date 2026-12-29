-- Online index for co-occurrence network edge ranking.
CREATE INDEX CONCURRENTLY IF NOT EXISTS evobio_topic_cooccurrence_weight_idx
  ON evobio_topic_cooccurrence (weight_90d DESC, weight_30d DESC);
