-- EvoBioRadar V9.9: index for fast filtering and ordering in /clips inbox.
CREATE INDEX CONCURRENTLY IF NOT EXISTS evobio_clips_kind_updated_idx ON evobio_clips (kind, updated_at DESC);
