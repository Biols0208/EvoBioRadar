-- EvoBioRadar V9.13: user-configured GitHub accounts whose starred repositories auto-sync into software tracking.
CREATE TABLE IF NOT EXISTS evobio_github_star_accounts (
  username text PRIMARY KEY,
  label text,
  bio_only boolean NOT NULL DEFAULT true,
  enabled boolean NOT NULL DEFAULT true,
  last_synced_at timestamptz,
  last_total_stars int NOT NULL DEFAULT 0,
  last_imported_count int NOT NULL DEFAULT 0,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
