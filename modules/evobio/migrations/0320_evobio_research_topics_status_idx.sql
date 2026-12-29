-- Online index for EvoBioRadar V3.0 trend status and adjusted growth ranking.
CREATE INDEX CONCURRENTLY IF NOT EXISTS evobio_research_topics_status_idx
  ON evobio_research_topics (status, growth_g_adj DESC, count_30d DESC);
