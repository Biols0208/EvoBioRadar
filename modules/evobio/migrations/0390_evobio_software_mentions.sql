CREATE TABLE IF NOT EXISTS evobio_software_mentions (
  slug text NOT NULL REFERENCES evobio_software_packages (slug) ON DELETE CASCADE,
  article_id text NOT NULL REFERENCES articles (id) ON DELETE CASCADE,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (slug, article_id)
);
