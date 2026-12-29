-- EvoBioRadar V6.0: user-defined focal taxon keywords merged into personal profile scoring.
ALTER TABLE evobio_calibration_overrides ADD COLUMN IF NOT EXISTS custom_taxa text[] NOT NULL DEFAULT '{}';
