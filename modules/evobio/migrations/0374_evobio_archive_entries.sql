CREATE TABLE IF NOT EXISTS evobio_archive_entries (
  uid text PRIMARY KEY,
  entity_type text NOT NULL,
  entity_id text NOT NULL,
  bucket text NOT NULL DEFAULT 'shelved',
  reason text NOT NULL DEFAULT 'archived',
  title text NOT NULL,
  subtitle text,
  url text,
  source_name text,
  summary text,
  note text,
  tags text[] NOT NULL DEFAULT '{}',
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  archived_at timestamptz NOT NULL DEFAULT now(),
  restored_at timestamptz
);
