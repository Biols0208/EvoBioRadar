ALTER TABLE evobio_software_packages
  ADD COLUMN IF NOT EXISTS github_stars integer;
