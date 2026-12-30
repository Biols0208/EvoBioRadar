-- Case-insensitive published_doi lookup index for evobio_paper_metadata.
CREATE INDEX CONCURRENTLY IF NOT EXISTS evobio_paper_metadata_lower_pub_doi_idx
  ON evobio_paper_metadata (lower(published_doi))
  WHERE published_doi IS NOT NULL;
