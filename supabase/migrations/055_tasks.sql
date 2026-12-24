-- RadaStudentów24 - Migration 055: tasks after a sitting ("Sprawy")
--
-- Who does what by when, usually out of a resolution. Admin / chair of the term
-- write them, the responsible person reports the status, the whole term reads.

CREATE TABLE IF NOT EXISTS tasks (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  term_id             UUID NOT NULL REFERENCES terms(id) ON DELETE CASCADE,
  resolution_id       UUID REFERENCES resolutions(id) ON DELETE SET NULL,
  assignee_mandate_id UUID REFERENCES mandates(id) ON DELETE SET NULL,
  title               TEXT NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 200),
  due_on              DATE,
  status              TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'done')),
  status_note         TEXT CHECK (char_length(status_note) <= 1000),
  done_at             TIMESTAMPTZ,
  created_by          UUID REFERENCES profiles(id),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS tasks_term_idx ON tasks(term_id, status, due_on);
CREATE INDEX IF NOT EXISTS tasks_resolution_idx ON tasks(resolution_id);
CREATE INDEX IF NOT EXISTS tasks_assignee_idx ON tasks(assignee_mandate_id);

ALTER TABLE tasks ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "task_read" ON tasks;
CREATE POLICY "task_read" ON tasks FOR SELECT TO authenticated USING (user_in_term(term_id));
DROP POLICY IF EXISTS "task_write" ON tasks;
CREATE POLICY "task_write" ON tasks FOR ALL TO authenticated
  USING (user_can_manage_term(term_id)) WITH CHECK (user_can_manage_term(term_id));

-- The person and the resolution must belong to the task's own term.
CREATE OR REPLACE FUNCTION guard_task()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.term_id <> OLD.term_id THEN RAISE EXCEPTION 'task_other_term'; END IF;
  IF NEW.assignee_mandate_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.assignee_mandate_id IS DISTINCT FROM OLD.assignee_mandate_id)
     AND NOT EXISTS (SELECT 1 FROM mandates m WHERE m.id = NEW.assignee_mandate_id AND m.term_id = NEW.term_id AND m.is_active) THEN
    RAISE EXCEPTION 'task_other_term';
  END IF;
  IF NEW.resolution_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM resolutions r WHERE r.id = NEW.resolution_id AND r.term_id = NEW.term_id) THEN
    RAISE EXCEPTION 'task_other_term';
  END IF;

  NEW.updated_at := now();
  IF TG_OP = 'INSERT' THEN NEW.created_by := auth.uid(); ELSE NEW.created_by := OLD.created_by; END IF;
  NEW.done_at := CASE WHEN NEW.status <> 'done' THEN NULL
                      WHEN TG_OP = 'UPDATE' AND OLD.status = 'done' THEN OLD.done_at
                      ELSE now() END;
  -- A new date or person deserves new reminders.
  IF TG_OP = 'UPDATE' AND (NEW.due_on IS DISTINCT FROM OLD.due_on OR NEW.assignee_mandate_id IS DISTINCT FROM OLD.assignee_mandate_id) THEN
    DELETE FROM push_events WHERE target_id = NEW.id AND event IN ('task_tomorrow', 'task_today', 'task_overdue');
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION guard_task() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS tasks_guard ON tasks;
CREATE TRIGGER tasks_guard BEFORE INSERT OR UPDATE ON tasks FOR EACH ROW EXECUTE FUNCTION guard_task();

-- The responsible person changes only the status and its note.
CREATE OR REPLACE FUNCTION set_task_status(p_task_id UUID, p_status TEXT, p_note TEXT)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE v tasks%ROWTYPE;
BEGIN
  SELECT * INTO v FROM tasks WHERE id = p_task_id;
  IF v.id IS NULL OR NOT (
    user_can_manage_term(v.term_id)
    OR (user_in_term(v.term_id) AND EXISTS (
      SELECT 1 FROM mandates m WHERE m.id = v.assignee_mandate_id AND m.profile_id = auth.uid() AND m.is_active AND m.term_id = v.term_id))
  ) THEN
    RAISE EXCEPTION 'not_authorized';
  END IF;
  UPDATE tasks SET status = p_status, status_note = nullif(btrim(p_note), '') WHERE id = p_task_id;
END;
$$;
REVOKE ALL ON FUNCTION set_task_status(UUID, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION set_task_status(UUID, TEXT, TEXT) TO authenticated;
