-- Online index for focal lab domain filtering and impact sorting.
CREATE INDEX CONCURRENTLY IF NOT EXISTS evobio_focal_labs_domain_idx
  ON evobio_focal_labs (domain, cited_by_count DESC);
