CREATE INDEX CONCURRENTLY IF NOT EXISTS evobio_paper_metadata_fp_idx ON evobio_paper_metadata (title_fingerprint) WHERE title_fingerprint IS NOT NULL;
