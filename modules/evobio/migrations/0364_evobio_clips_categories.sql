ALTER TABLE evobio_clips ADD COLUMN IF NOT EXISTS categories text[] NOT NULL DEFAULT '{}';
