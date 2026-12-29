ALTER TABLE evobio_bookmarks ADD COLUMN IF NOT EXISTS tags text[] NOT NULL DEFAULT '{}';
