CREATE INDEX CONCURRENTLY IF NOT EXISTS evobio_data_resources_repo_idx ON evobio_data_resources (repository, first_seen_at DESC);
