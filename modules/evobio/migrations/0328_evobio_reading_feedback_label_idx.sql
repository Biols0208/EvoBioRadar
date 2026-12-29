-- Online index for EvoBioRadar V4.0 feedback label filtering and recency.
CREATE INDEX CONCURRENTLY IF NOT EXISTS evobio_reading_feedback_label_idx
  ON evobio_reading_feedback (label, updated_at DESC);
