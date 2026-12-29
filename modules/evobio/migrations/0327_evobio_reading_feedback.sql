-- EvoBioRadar V4.0: reader feedback labels mapped to SelectBench gold decisions.
CREATE TABLE IF NOT EXISTS evobio_reading_feedback (
  article_id       text PRIMARY KEY REFERENCES articles(id) ON DELETE CASCADE,
  label            text NOT NULL,
  gold_decision    text NOT NULL,
  note             text,
  matched_topics   text[] NOT NULL DEFAULT '{}',
  scientific_score integer,
  relevance_score  integer,
  source_id        text,
  category         text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
