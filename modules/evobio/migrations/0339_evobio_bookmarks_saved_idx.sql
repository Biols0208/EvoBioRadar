CREATE INDEX CONCURRENTLY IF NOT EXISTS evobio_bookmarks_saved_at_idx
  ON evobio_bookmarks (saved_at DESC);
