-- Case-insensitive DOI lookup index for evobio_paper_metadata.
CREATE INDEX CONCURRENTLY IF NOT EXISTS evobio_paper_metadata_lower_doi_idx
  ON evobio_paper_metadata (lower(doi))
  WHERE doi IS NOT NULL;
