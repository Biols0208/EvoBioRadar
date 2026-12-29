-- EvoBioRadar V3.0: curated and dynamically discovered research topics with multi-window growth metrics.
CREATE TABLE IF NOT EXISTS evobio_research_topics (
  slug                  text PRIMARY KEY,
  name                  text NOT NULL,
  name_en               text,
  source                text NOT NULL DEFAULT 'curated',
  description           text,
  count_7d              integer NOT NULL DEFAULT 0,
  count_30d             integer NOT NULL DEFAULT 0,
  count_prev90          integer NOT NULL DEFAULT 0,
  count_90d             integer NOT NULL DEFAULT 0,
  count_365d            integer NOT NULL DEFAULT 0,
  monthly_baseline      double precision NOT NULL DEFAULT 0,
  growth_fold           double precision NOT NULL DEFAULT 1,
  growth_g              double precision NOT NULL DEFAULT 0,
  growth_g_adj          double precision NOT NULL DEFAULT 0,
  burst_score           double precision NOT NULL DEFAULT 0,
  independent_teams_30d integer NOT NULL DEFAULT 0,
  taxon_spread_30d      integer NOT NULL DEFAULT 0,
  taxa_30d              text[] NOT NULL DEFAULT '{}',
  status                text NOT NULL DEFAULT 'low_base',
  sample_article_ids    text[] NOT NULL DEFAULT '{}',
  updated_at            timestamptz NOT NULL DEFAULT now()
);
