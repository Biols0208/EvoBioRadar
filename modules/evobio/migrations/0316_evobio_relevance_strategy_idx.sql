CREATE INDEX CONCURRENTLY IF NOT EXISTS evobio_relevance_strategy_idx ON evobio_research_relevance (strategy, relevance_score DESC, updated_at DESC);
