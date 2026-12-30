ALTER TABLE evobio_clips
  ADD COLUMN IF NOT EXISTS archived_at timestamptz;
