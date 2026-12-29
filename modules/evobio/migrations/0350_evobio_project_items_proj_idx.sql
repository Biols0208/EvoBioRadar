-- EvoBioRadar V9.0: index project materials by project and recency.
CREATE INDEX CONCURRENTLY IF NOT EXISTS evobio_project_items_proj_idx ON evobio_project_items (project_id, added_at DESC);
