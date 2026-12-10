CREATE OR REPLACE FUNCTION entries_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'entries are append-only';
END;
$$ LANGUAGE plpgsql;
