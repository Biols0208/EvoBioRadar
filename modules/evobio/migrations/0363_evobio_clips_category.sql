ALTER TABLE evobio_clips ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT 'general';
