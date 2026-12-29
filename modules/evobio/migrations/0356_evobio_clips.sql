-- EvoBioRadar V9.9: local clips inbox for WeChat articles, AI chat links/transcripts, Markdown notes & web clips.
CREATE TABLE IF NOT EXISTS evobio_clips (
  id text PRIMARY KEY,
  kind text NOT NULL DEFAULT 'wechat',
  title text NOT NULL,
  url text UNIQUE,
  source_name text NOT NULL DEFAULT '',
  author text,
  published_at text,
  summary text,
  content_md text,
  cover_url text,
  tags text[] NOT NULL DEFAULT '{}',
  note text,
  fetch_status text NOT NULL DEFAULT 'ok',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
