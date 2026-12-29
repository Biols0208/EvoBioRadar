-- EvoBioRadar V8.6: zero-token Graphical Abstract / og:image URL for scholarly papers.
ALTER TABLE evobio_paper_metadata ADD COLUMN IF NOT EXISTS image_url text;
