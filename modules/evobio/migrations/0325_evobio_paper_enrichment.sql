-- EvoBioRadar V4.0: Crossref, OpenAlex, and Europe PMC OA enrichment metadata.
CREATE TABLE IF NOT EXISTS evobio_paper_enrichment (
  article_id              text PRIMARY KEY REFERENCES articles(id) ON DELETE CASCADE,
  enrichment_status       text NOT NULL DEFAULT 'pending',
  crossref_preprint_doi   text,
  crossref_published_doi  text,
  openalex_id             text,
  cited_by_count          integer,
  referenced_works_count  integer,
  corresponding_orcid     text,
  author_team_id          text,
  institution_name        text,
  institution_ror         text,
  institution_country     text,
  oa_topics               text[] NOT NULL DEFAULT '{}',
  pmcid                   text,
  oa_fulltext_excerpt     text,
  oa_sections_found       text[] NOT NULL DEFAULT '{}',
  enriched_at             timestamptz,
  attempts                integer NOT NULL DEFAULT 0,
  last_error              text,
  updated_at              timestamptz NOT NULL DEFAULT now()
);
