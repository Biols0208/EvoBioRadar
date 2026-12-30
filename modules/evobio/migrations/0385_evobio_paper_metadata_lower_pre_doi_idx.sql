-- Case-insensitive preprint_doi lookup index for evobio_paper_metadata.
CREATE INDEX CONCURRENTLY IF NOT EXISTS evobio_paper_metadata_lower_pre_doi_idx
  ON evobio_paper_metadata (lower(preprint_doi))
  WHERE preprint_doi IS NOT NULL;
