ALTER TABLE evobio_software_packages ADD COLUMN IF NOT EXISTS starred_by text[] NOT NULL DEFAULT '{}';
