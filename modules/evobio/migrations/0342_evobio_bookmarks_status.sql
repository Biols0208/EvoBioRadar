ALTER TABLE evobio_bookmarks ADD COLUMN IF NOT EXISTS reading_status text NOT NULL DEFAULT 'to_read';
