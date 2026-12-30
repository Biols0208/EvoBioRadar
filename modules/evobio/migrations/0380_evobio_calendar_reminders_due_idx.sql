CREATE INDEX CONCURRENTLY IF NOT EXISTS evobio_calendar_reminders_due_idx
  ON evobio_calendar_reminders (done, due_date);
