-- EvoBioRadar V8.6: zero-token RSS thumbnail URL for hot news items.
ALTER TABLE evobio_hot_items ADD COLUMN IF NOT EXISTS image_url text;
