-- EvoBioRadar V5.0: OpenAlex 10-year historical topic baselines for 1M/6M/1Y/2Y trend comparisons.
CREATE TABLE IF NOT EXISTS evobio_topic_baselines (
  topic_slug     text PRIMARY KEY,
  openalex_query text NOT NULL,
  years_covered  integer NOT NULL DEFAULT 10,
  yearly_counts  jsonb NOT NULL DEFAULT '{}'::jsonb,
  monthly_counts jsonb NOT NULL DEFAULT '{}'::jsonb,
  period_metrics jsonb NOT NULL DEFAULT '{}'::jsonb,
  total_10y      integer NOT NULL DEFAULT 0,
  synced_at      timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
