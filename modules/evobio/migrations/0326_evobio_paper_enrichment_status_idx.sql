-- Online index for EvoBioRadar V4.0 enrichment queue lookups.
CREATE INDEX CONCURRENTLY IF NOT EXISTS evobio_paper_enrichment_status_idx
  ON evobio_paper_enrichment (enrichment_status, updated_at DESC);
