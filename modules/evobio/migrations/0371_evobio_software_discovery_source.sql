ALTER TABLE evobio_software_packages
  ADD COLUMN IF NOT EXISTS discovery_source text NOT NULL DEFAULT 'watchlist';
