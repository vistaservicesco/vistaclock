DROP TRIGGER IF EXISTS entries_no_update ON entries;

CREATE TABLE IF NOT EXISTS workers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  pin TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS purchase_orders (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'manual',
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS shifts (
  seq BIGSERIAL PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,
  worker_id TEXT NOT NULL REFERENCES workers (id),
  worker_name TEXT NOT NULL,
  po TEXT NOT NULL,
  clock_in_at TIMESTAMPTZ NOT NULL,
  clock_in_timestamp TEXT NOT NULL,
  clock_in_chicago TEXT NOT NULL,
  clock_out_at TIMESTAMPTZ,
  clock_out_timestamp TEXT,
  clock_out_chicago TEXT,
  hours NUMERIC(12, 4),
  user_agent TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS shifts_one_open_per_worker
  ON shifts (worker_id)
  WHERE clock_out_at IS NULL;

CREATE OR REPLACE FUNCTION shifts_mutable_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'shifts cannot be deleted';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF OLD.clock_out_at IS NOT NULL THEN
      RAISE EXCEPTION 'closed shifts cannot be changed';
    END IF;
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.seq IS DISTINCT FROM OLD.seq
       OR NEW.worker_id IS DISTINCT FROM OLD.worker_id
       OR NEW.worker_name IS DISTINCT FROM OLD.worker_name
       OR NEW.po IS DISTINCT FROM OLD.po
       OR NEW.clock_in_at IS DISTINCT FROM OLD.clock_in_at
       OR NEW.clock_in_timestamp IS DISTINCT FROM OLD.clock_in_timestamp
       OR NEW.clock_in_chicago IS DISTINCT FROM OLD.clock_in_chicago
       OR NEW.user_agent IS DISTINCT FROM OLD.user_agent THEN
      RAISE EXCEPTION 'only clock-out fields may change on an open shift';
    END IF;
    IF NEW.clock_out_at IS NULL OR NEW.hours IS NULL THEN
      RAISE EXCEPTION 'clock-out requires an end time and hours';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS shifts_no_delete_or_rewrite ON shifts;
CREATE TRIGGER shifts_no_delete_or_rewrite
BEFORE UPDATE OR DELETE ON shifts
FOR EACH ROW EXECUTE FUNCTION shifts_mutable_guard();
