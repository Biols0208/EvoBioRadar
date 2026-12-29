-- EvoBioRadar V9.0: index research notes by pinned status and last update.
CREATE INDEX CONCURRENTLY IF NOT EXISTS evobio_research_notes_updated_idx ON evobio_research_notes (pinned DESC, updated_at DESC);
