-- EvoBioRadar V4.0: active personal-interest weight calibration overrides.
CREATE TABLE IF NOT EXISTS evobio_calibration_overrides (
  id                   text PRIMARY KEY DEFAULT 'active',
  topic_weight_deltas  jsonb NOT NULL DEFAULT '{}'::jsonb,
  focal_taxa_delta     integer NOT NULL DEFAULT 0,
  recommended_t1       integer,
  recommended_t1_5     integer,
  recommended_t2       integer,
  feedback_count       integer NOT NULL DEFAULT 0,
  applied_at           timestamptz,
  updated_at           timestamptz NOT NULL DEFAULT now()
);
