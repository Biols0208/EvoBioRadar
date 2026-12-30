ALTER TABLE evobio_focal_labs ADD COLUMN IF NOT EXISTS extra_openalex_ids text[] NOT NULL DEFAULT '{}';
