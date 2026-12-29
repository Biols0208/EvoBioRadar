CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS evobio_software_repo_idx ON evobio_software_packages (lower(repo)) WHERE repo IS NOT NULL;
