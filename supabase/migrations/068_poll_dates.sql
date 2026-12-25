-- RadaStudentów24 - Migration 068
-- Finding a date: a poll whose options are dates, and the sitting made from it.
-- Who may ask, answer and read stays as for every poll (migrations 023, 063).

ALTER TABLE poll_options ADD COLUMN starts_at TIMESTAMPTZ;
ALTER TABLE polls ADD COLUMN session_id UUID REFERENCES sessions(id) ON DELETE SET NULL;

-- The sitting must belong to the council that was asked.
CREATE FUNCTION guard_poll_session() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF NEW.session_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM sessions s WHERE s.id = NEW.session_id AND s.term_id = NEW.term_id
  ) THEN
    RAISE EXCEPTION 'session_of_another_term';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER polls_session_guard BEFORE INSERT OR UPDATE OF session_id, term_id ON polls
  FOR EACH ROW EXECUTE FUNCTION guard_poll_session();
REVOKE ALL ON FUNCTION guard_poll_session() FROM PUBLIC, anon, authenticated;
