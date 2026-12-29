-- EvoBioRadar V6.0: user-defined interest keywords merged into personal profile scoring.
ALTER TABLE evobio_calibration_overrides ADD COLUMN IF NOT EXISTS custom_keywords text[] NOT NULL DEFAULT '{}';
