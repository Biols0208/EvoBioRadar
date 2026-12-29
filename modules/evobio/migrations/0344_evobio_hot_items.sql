CREATE TABLE IF NOT EXISTS evobio_hot_items (
  id text PRIMARY KEY,
  feed_id text NOT NULL,
  feed_name text NOT NULL,
  lang text NOT NULL DEFAULT 'zh',
  title text NOT NULL,
  url text NOT NULL UNIQUE,
  summary text,
  matched_tags text[] NOT NULL DEFAULT '{}',
  published_at timestamptz NOT NULL DEFAULT now(),
  fetched_at timestamptz NOT NULL DEFAULT now()
);
