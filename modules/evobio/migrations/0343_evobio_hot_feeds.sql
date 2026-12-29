CREATE TABLE IF NOT EXISTS evobio_hot_feeds (
  id text PRIMARY KEY,
  name text NOT NULL,
  url text NOT NULL UNIQUE,
  lang text NOT NULL DEFAULT 'zh',
  filter_mode text NOT NULL DEFAULT 'keyword',
  enabled boolean NOT NULL DEFAULT true,
  is_custom boolean NOT NULL DEFAULT false,
  last_ok_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
