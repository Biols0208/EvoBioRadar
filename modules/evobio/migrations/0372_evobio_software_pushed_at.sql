ALTER TABLE evobio_software_packages
  ADD COLUMN IF NOT EXISTS pushed_at timestamptz;
