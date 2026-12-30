CREATE TABLE IF NOT EXISTS evobio_calendar_reminders (
  id text PRIMARY KEY,
  title text NOT NULL,
  due_date text NOT NULL,
  category text NOT NULL DEFAULT 'reminder',
  priority text NOT NULL DEFAULT 'normal',
  project_id text,
  note text,
  done boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
