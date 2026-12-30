CREATE INDEX CONCURRENTLY IF NOT EXISTS evobio_archive_entries_active_idx
  ON evobio_archive_entries (entity_type, archived_at DESC)
  WHERE restored_at IS NULL;
