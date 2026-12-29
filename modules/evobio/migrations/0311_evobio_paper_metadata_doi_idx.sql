CREATE INDEX CONCURRENTLY IF NOT EXISTS evobio_paper_metadata_doi_idx ON evobio_paper_metadata (doi) WHERE doi IS NOT NULL;
