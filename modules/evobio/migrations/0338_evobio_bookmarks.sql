-- EvoBioRadar: local PostgreSQL persistence for reader bookmarks (mirrored to local JSON on disk).
CREATE TABLE IF NOT EXISTS evobio_bookmarks (
  article_id   text PRIMARY KEY,
  title        text NOT NULL,
  summary      text,
  source_name  text NOT NULL DEFAULT '',
  published_at text,
  score        integer,
  ai_selected  boolean NOT NULL DEFAULT false,
  saved_at     timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
