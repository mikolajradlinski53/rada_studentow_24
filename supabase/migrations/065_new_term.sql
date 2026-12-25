-- RadaStudentów24 - Migration 065: a new term
--   1. start_term() ends the running term and opens the next one in one step.
--   2. Rights end with the term, not only with the mandate. Mandates of an ended term
--      stay active on paper: the protocols and the attendance of that term are read from
--      them. What it left unfinished passes to the presidium of the running term.
--   3. An ended term keeps its number of seats, so its quorum doesn't change with the
--      next council.

ALTER TABLE terms ADD COLUMN total_seats INT CHECK (total_seats BETWEEN 1 AND 500);
COMMENT ON COLUMN terms.total_seats IS 'Seats when the term ended; NULL while it runs (organs.total_seats).';
CREATE UNIQUE INDEX terms_one_active_per_organ ON terms (organ_id) WHERE is_active;

-- Rights ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION user_in_term(p_term_id UUID)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT is_platform_admin() OR (EXISTS (
    SELECT 1 FROM mandates m JOIN terms t ON t.id = m.term_id
    WHERE m.term_id = p_term_id AND t.is_active AND m.profile_id = auth.uid() AND m.is_active
  ) AND mfa_ok());
$$;

CREATE OR REPLACE FUNCTION user_can_manage_term(p_term_id UUID)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT is_platform_admin() OR (EXISTS (
    SELECT 1 FROM mandates m JOIN terms t ON t.id = m.term_id
    WHERE m.term_id = p_term_id AND t.is_active AND m.profile_id = auth.uid()
      AND m.is_active AND m.role IN ('admin', 'chair')
  ) AND mfa_ok());
$$;

CREATE OR REPLACE FUNCTION user_is_term_kr(p_term_id UUID)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM mandates m JOIN terms t ON t.id = m.term_id
    WHERE m.term_id = p_term_id AND t.is_active AND m.profile_id = auth.uid() AND m.is_active AND m.role = 'auditor'
  ) AND mfa_ok();
$$;

-- A sitting is looked after by whoever holds the office now, in the running term of its
-- organ. For a sitting of that term nothing changes.
CREATE OR REPLACE FUNCTION user_can_manage_session(p_session_id UUID)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT is_platform_admin() OR (EXISTS (
    SELECT 1 FROM sessions s JOIN terms t ON t.organ_id = s.organ_id AND t.is_active JOIN mandates m ON m.term_id = t.id
    WHERE s.id = p_session_id AND m.profile_id = auth.uid() AND m.is_active
      AND (m.role IN ('admin', 'chair') OR s.chaired_by = m.profile_id)
  ) AND mfa_ok());
$$;

CREATE OR REPLACE FUNCTION user_can_write_protocol(p_session_id UUID)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT user_can_manage_session(p_session_id) OR (EXISTS (
    SELECT 1 FROM sessions s JOIN terms t ON t.organ_id = s.organ_id AND t.is_active JOIN mandates m ON m.term_id = t.id
    WHERE s.id = p_session_id AND m.profile_id = auth.uid() AND m.is_active
      AND (m.role = 'secretary' OR s.protocol_by = m.profile_id)
  ) AND mfa_ok());
$$;

CREATE OR REPLACE FUNCTION user_is_session_auditor(p_session_id UUID)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT is_platform_admin() OR (CASE
    WHEN session_has_scrutineers(p_session_id) THEN EXISTS (
      SELECT 1 FROM session_scrutineers k JOIN sessions s ON s.id = k.session_id
      WHERE k.session_id = p_session_id AND k.profile_id = auth.uid()
        AND s.status IN ('draft', 'scheduled', 'in_progress')
    )
    ELSE EXISTS (
      SELECT 1 FROM sessions s JOIN mandates m ON m.term_id = s.term_id
      WHERE s.id = p_session_id AND m.profile_id = auth.uid() AND m.is_active AND m.role = 'auditor'
        AND EXISTS (SELECT 1 FROM terms t WHERE t.id = s.term_id AND t.is_active)
    )
  END AND mfa_ok());
$$;

CREATE OR REPLACE FUNCTION cast_deciding_vote(p_vote_id uuid, p_choice text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public
AS $$
DECLARE v_result TEXT; v_term UUID;
BEGIN
  IF p_choice NOT IN ('for', 'against') THEN RAISE EXCEPTION 'invalid_choice'; END IF;
  SELECT v.result, s.term_id INTO v_result, v_term
  FROM votes v JOIN sessions s ON s.id = v.session_id WHERE v.id = p_vote_id
  FOR NO KEY UPDATE OF v;
  IF v_result IS DISTINCT FROM 'tie' THEN RAISE EXCEPTION 'not_a_tie'; END IF;
  IF NOT mfa_ok() OR NOT EXISTS (SELECT 1 FROM terms t WHERE t.id = v_term AND t.is_active) OR NOT EXISTS (
    SELECT 1 FROM mandates m
    WHERE m.term_id = v_term AND m.profile_id = auth.uid() AND m.is_active AND m.role = 'chair'
  ) THEN
    RAISE EXCEPTION 'not_authorized';
  END IF;

  UPDATE votes SET
    result = CASE WHEN p_choice = 'for' THEN 'passed' ELSE 'rejected' END,
    deciding_vote = p_choice, deciding_by = auth.uid()
  WHERE id = p_vote_id;
END;
$$;

-- Also for a resolution that an ended term passed but never wrote down.
CREATE OR REPLACE FUNCTION next_resolution_number(p_term_id UUID)
RETURNS INT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_next INT;
BEGIN
  IF NOT user_can_manage_term(p_term_id) AND NOT EXISTS (
    SELECT 1 FROM sessions s WHERE s.term_id = p_term_id AND user_can_manage_session(s.id)
  ) THEN
    RAISE EXCEPTION 'not_authorized';
  END IF;
  UPDATE terms SET resolution_counter = resolution_counter + 1 WHERE id = p_term_id RETURNING resolution_counter INTO v_next;
  RETURN v_next;
END;
$$;

-- Seats of an ended term -------------------------------------------------------
CREATE OR REPLACE FUNCTION calculate_quorum(p_session_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_total_seats INT; v_quorum_type TEXT; v_quorum_value NUMERIC; v_present INT; v_required INT;
BEGIN
  SELECT coalesce(s.trial_seats, t.total_seats, o.total_seats), CASE WHEN s.trial_seats IS NULL THEN o.quorum_type ELSE 'majority' END, o.quorum_value INTO v_total_seats, v_quorum_type, v_quorum_value
  FROM sessions s JOIN organs o ON o.id = s.organ_id JOIN terms t ON t.id = s.term_id WHERE s.id = p_session_id;

  SELECT COUNT(*) INTO v_present
  FROM attendance a JOIN mandates m ON m.id = a.mandate_id
  WHERE a.session_id = p_session_id AND a.status IN ('present', 'late') AND is_voting_role(m.role);

  CASE v_quorum_type
    WHEN 'majority' THEN v_required := (v_total_seats / 2) + 1;
    WHEN 'two_thirds' THEN v_required := CEIL(v_total_seats * 2.0 / 3);
    WHEN 'custom' THEN v_required := COALESCE(v_quorum_value, (v_total_seats / 2) + 1);
  END CASE;

  RETURN jsonb_build_object(
    'total_seats', v_total_seats, 'present', v_present,
    'required', v_required, 'has_quorum', v_present >= v_required
  );
END;
$$;

-- Tasks -----------------------------------------------------------------------
CREATE OR REPLACE FUNCTION guard_task()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.term_id <> OLD.term_id
     AND coalesce(current_setting('rada.new_term', true), '') <> 'on' THEN RAISE EXCEPTION 'task_other_term'; END IF;
  IF NEW.assignee_mandate_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.assignee_mandate_id IS DISTINCT FROM OLD.assignee_mandate_id)
     AND NOT EXISTS (SELECT 1 FROM mandates m WHERE m.id = NEW.assignee_mandate_id AND m.term_id = NEW.term_id AND m.is_active) THEN
    RAISE EXCEPTION 'task_other_term';
  END IF;
  -- Open tasks move to the next term and stay tied to the resolution they came from.
  IF NEW.resolution_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.resolution_id IS DISTINCT FROM OLD.resolution_id)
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

-- The change of term ------------------------------------------------------------
-- p_term_id: the running term as the admin saw it, so a second tap does nothing.
-- p_mandate_ids: its mandates that go on, with the same role.
CREATE FUNCTION start_term(p_term_id UUID, p_label TEXT, p_starts DATE, p_ends DATE, p_seats INT, p_mandate_ids UUID[])
RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  old terms%ROWTYPE; v_org UUID; v_seats INT; v_new UUID; v_ids UUID[] := coalesce(p_mandate_ids, '{}');
  v_label TEXT := btrim(coalesce(p_label, '')); v_people INT; v_sittings INT; v_tasks INT;
BEGIN
  SELECT o.org_id, o.total_seats INTO v_org, v_seats FROM terms t JOIN organs o ON o.id = t.organ_id WHERE t.id = p_term_id;
  IF v_org IS NULL OR NOT user_is_org_admin(v_org) THEN RAISE EXCEPTION 'not_authorized'; END IF;
  SELECT * INTO old FROM terms WHERE id = p_term_id FOR UPDATE;
  IF old.is_active IS NOT TRUE THEN RAISE EXCEPTION 'term_not_active'; END IF;

  IF v_label = '' OR char_length(v_label) > 40 THEN RAISE EXCEPTION 'label_required'; END IF;
  -- The label is part of every signature: the same one would repeat "Uchwała 1/...".
  IF EXISTS (SELECT 1 FROM terms t WHERE t.organ_id = old.organ_id AND lower(btrim(t.label)) = lower(v_label)) THEN
    RAISE EXCEPTION 'label_taken';
  END IF;
  IF p_starts IS NULL OR p_ends IS NULL OR p_ends <= p_starts OR p_starts <= old.starts_at THEN RAISE EXCEPTION 'bad_dates'; END IF;
  IF p_seats IS NULL OR p_seats NOT BETWEEN 1 AND 500 THEN RAISE EXCEPTION 'bad_seats'; END IF;
  IF EXISTS (SELECT 1 FROM sessions s WHERE s.term_id = p_term_id AND s.status = 'in_progress') THEN RAISE EXCEPTION 'sitting_under_way'; END IF;
  IF EXISTS (SELECT 1 FROM unnest(v_ids) x WHERE NOT EXISTS (
       SELECT 1 FROM mandates m WHERE m.id = x AND m.term_id = p_term_id AND m.is_active)) THEN
    RAISE EXCEPTION 'bad_mandate';
  END IF;
  -- Somebody has to be able to let the new council in.
  IF NOT is_platform_admin() AND NOT EXISTS (
       SELECT 1 FROM mandates m WHERE m.id = ANY (v_ids) AND m.profile_id = auth.uid() AND m.role = 'admin') THEN
    RAISE EXCEPTION 'keep_yourself';
  END IF;

  UPDATE terms SET is_active = false, total_seats = v_seats, ends_at = greatest(starts_at, least(ends_at, p_starts - 1)) WHERE id = p_term_id;
  INSERT INTO terms (organ_id, label, starts_at, ends_at, is_active) VALUES (old.organ_id, v_label, p_starts, p_ends, true) RETURNING id INTO v_new;
  UPDATE organs SET total_seats = p_seats WHERE id = old.organ_id;
  INSERT INTO mandates (term_id, profile_id, role, label)
  SELECT v_new, m.profile_id, m.role, m.label FROM mandates m WHERE m.id = ANY (v_ids);
  GET DIAGNOSTICS v_people = ROW_COUNT;

  -- Coming sittings: same date, agenda and materials; the new council answers "Będę" itself.
  DELETE FROM session_rsvps r USING sessions s WHERE s.id = r.session_id AND s.term_id = p_term_id AND s.status IN ('draft', 'scheduled');
  DELETE FROM attendance a USING sessions s WHERE s.id = a.session_id AND s.term_id = p_term_id AND s.status IN ('draft', 'scheduled');
  DELETE FROM push_events e USING sessions s WHERE s.id = e.target_id AND s.term_id = p_term_id AND s.status IN ('draft', 'scheduled')
    AND e.event IN ('reminder_today', 'reminder_tomorrow');
  UPDATE sessions s SET term_id = v_new,
    chaired_by = (SELECT m.profile_id FROM mandates m WHERE m.term_id = v_new AND m.profile_id = s.chaired_by),
    protocol_by = (SELECT m.profile_id FROM mandates m WHERE m.term_id = v_new AND m.profile_id = s.protocol_by)
  WHERE s.term_id = p_term_id AND s.status IN ('draft', 'scheduled');
  GET DIAGNOSTICS v_sittings = ROW_COUNT;

  -- Unfinished tasks: with the same person if they go on, otherwise with nobody.
  PERFORM set_config('rada.new_term', 'on', true);
  UPDATE tasks k SET term_id = v_new,
    assignee_mandate_id = (SELECT n.id FROM mandates m JOIN mandates n ON n.profile_id = m.profile_id AND n.term_id = v_new
                           WHERE m.id = k.assignee_mandate_id)
  WHERE k.term_id = p_term_id AND k.status <> 'done';
  GET DIAGNOSTICS v_tasks = ROW_COUNT;
  PERFORM set_config('rada.new_term', '', true);

  UPDATE polls SET closed_at = now() WHERE term_id = p_term_id AND closed_at IS NULL;

  INSERT INTO audit_log (org_id, actor_id, action, target_type, target_id, metadata)
  VALUES (v_org, auth.uid(), 'term.started', 'org', v_org,
          jsonb_build_object('term', v_label, 'before', old.label, 'people', v_people, 'sittings', v_sittings, 'tasks', v_tasks, 'seats', p_seats));
  RETURN v_new;
END;
$$;
REVOKE ALL ON FUNCTION start_term(UUID, TEXT, DATE, DATE, INT, UUID[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION start_term(UUID, TEXT, DATE, DATE, INT, UUID[]) TO authenticated;
