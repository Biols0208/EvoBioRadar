-- EvoBioRadar V6.0: preference adjustment history snapshots for safe gradual drift and rollback.
CREATE TABLE IF NOT EXISTS evobio_preference_history (
  id                bigserial PRIMARY KEY,
  source            text NOT NULL,
  starred_count     integer NOT NULL DEFAULT 0,
  applied_deltas    jsonb NOT NULL DEFAULT '{}'::jsonb,
  custom_keywords   text[] NOT NULL DEFAULT '{}',
  custom_taxa       text[] NOT NULL DEFAULT '{}',
  previous_deltas   jsonb NOT NULL DEFAULT '{}'::jsonb,
  previous_keywords text[] NOT NULL DEFAULT '{}',
  previous_taxa     text[] NOT NULL DEFAULT '{}',
  note              text,
  created_at        timestamptz NOT NULL DEFAULT now()
);
