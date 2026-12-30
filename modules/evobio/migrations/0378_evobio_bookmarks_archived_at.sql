ALTER TABLE evobio_bookmarks
  ADD COLUMN IF NOT EXISTS archived_at timestamptz;
