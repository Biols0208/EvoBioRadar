CREATE INDEX CONCURRENTLY IF NOT EXISTS evobio_software_stars_idx
  ON evobio_software_packages (github_stars DESC NULLS LAST);
