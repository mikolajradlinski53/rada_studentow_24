-- RadaStudentów24 - Migration 054: trial sittings
--
-- A rehearsal in the real council: same rules and screens, but its quorum counts
-- from the number of participants (trial_seats), it makes no resolutions, stays
-- out of attendance statistics and notifies only the people taking part.
-- trial_seats IS NULL = a real sitting. It can't change after the sitting is
-- created: otherwise a real vote could borrow the lower quorum of a rehearsal.

ALTER TABLE sessions ADD COLUMN IF NOT EXISTS trial_seats INT;
ALTER TABLE sessions DROP CONSTRAINT IF EXISTS sessions_trial_seats_check;
ALTER TABLE sessions ADD CONSTRAINT sessions_trial_seats_check
  CHECK (trial_seats IS NULL OR (trial_seats BETWEEN 2 AND 100 AND kind = 'sitting'));

CREATE OR REPLACE FUNCTION guard_trial_session()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.trial_seats IS DISTINCT FROM OLD.trial_seats THEN
    RAISE EXCEPTION 'trial_is_fixed';
  END IF;
  -- The name says so everywhere: projector, protocol, committee panel, notifications.
  IF NEW.trial_seats IS NOT NULL AND NEW.title NOT LIKE 'Próba: %' THEN
    NEW.title := 'Próba: ' || NEW.title;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS sessions_trial_guard ON sessions;
CREATE TRIGGER sessions_trial_guard BEFORE INSERT OR UPDATE ON sessions
  FOR EACH ROW EXECUTE FUNCTION guard_trial_session();

CREATE OR REPLACE FUNCTION guard_trial_resolution()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM sessions s WHERE s.id = NEW.session_id AND s.trial_seats IS NOT NULL) THEN
    RAISE EXCEPTION 'trial_has_no_resolutions';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION guard_trial_resolution() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS resolutions_trial_guard ON resolutions;
CREATE TRIGGER resolutions_trial_guard BEFORE INSERT OR UPDATE OF session_id ON resolutions
  FOR EACH ROW EXECUTE FUNCTION guard_trial_resolution();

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
  SELECT coalesce(s.trial_seats, o.total_seats), CASE WHEN s.trial_seats IS NULL THEN o.quorum_type ELSE 'majority' END, o.quorum_value INTO v_total_seats, v_quorum_type, v_quorum_value
  FROM sessions s JOIN organs o ON o.id = s.organ_id WHERE s.id = p_session_id;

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

CREATE OR REPLACE FUNCTION auto_create_resolution()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Only on the transition into "public and passed".
  IF NEW.result = 'passed' AND NEW.results_announced_at IS NOT NULL
     AND NOT (TG_OP = 'UPDATE' AND OLD.result IS NOT DISTINCT FROM 'passed' AND OLD.results_announced_at IS NOT NULL)
     AND NOT EXISTS (SELECT 1 FROM sessions s WHERE s.id = NEW.session_id AND s.trial_seats IS NOT NULL) THEN
    PERFORM create_resolution_for_vote(NEW.id);
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  -- Never block announcing a result; the chair can still create it by hand.
  RAISE WARNING 'auto_create_resolution(%): %', NEW.id, SQLERRM;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION term_member_stats(p_term_id UUID)
RETURNS TABLE (
  mandate_id UUID, full_name TEXT, role TEXT,
  sittings_total INT, sittings_present INT,
  votes_total INT, votes_cast INT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org UUID;
BEGIN
  SELECT o.org_id INTO v_org FROM terms t JOIN organs o ON o.id = t.organ_id WHERE t.id = p_term_id;
  IF v_org IS NULL OR NOT user_has_org_access(v_org) THEN
    RETURN;
  END IF;

  RETURN QUERY
  WITH held AS (
    -- Sittings only: a circular vote has no roll call, so it isn't "attendance".
    SELECT s.id FROM sessions s
    WHERE s.term_id = p_term_id AND s.kind = 'sitting' AND s.trial_seats IS NULL AND s.opened_at IS NOT NULL
      AND s.status IN ('in_progress', 'closed', 'protocol_pending', 'archived')
  ),
  closed_votes AS (
    -- ...but its vote does count toward vote participation.
    SELECT v.id FROM votes v JOIN sessions s ON s.id = v.session_id
    WHERE s.term_id = p_term_id AND v.status = 'closed'
      AND (s.id IN (SELECT id FROM held) OR s.kind = 'circular')
  )
  SELECT
    m.id,
    p.full_name,
    m.role,
    (SELECT count(*)::int FROM held),
    (SELECT count(*)::int FROM attendance a
      WHERE a.mandate_id = m.id AND a.session_id IN (SELECT id FROM held)
        AND a.status IN ('present', 'late', 'left_early')),
    (SELECT count(*)::int FROM closed_votes),
    (SELECT count(*)::int FROM ballots b WHERE b.mandate_id = m.id AND b.vote_id IN (SELECT id FROM closed_votes))
      + (SELECT count(*)::int FROM secret_ballot_receipts r WHERE r.mandate_id = m.id AND r.vote_id IN (SELECT id FROM closed_votes))
  FROM mandates m
  JOIN profiles p ON p.id = m.profile_id
  WHERE m.term_id = p_term_id AND m.is_active;
END;
$$;

CREATE OR REPLACE FUNCTION claim_push_broadcast(p_event TEXT, p_target_id UUID)
RETURNS TABLE (sub_endpoint TEXT, sub_p256dh TEXT, sub_auth TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_session UUID;
  v_term    UUID;
  v_claimed INT;
BEGIN
  IF p_event = 'vote_opened' THEN
    SELECT v.session_id INTO v_session FROM votes v WHERE v.id = p_target_id AND v.status = 'open';
  ELSIF p_event = 'session_opened' THEN
    SELECT s.id INTO v_session FROM sessions s WHERE s.id = p_target_id AND s.status = 'in_progress';
  ELSIF p_event = 'poll_opened' THEN
    SELECT p.term_id INTO v_term FROM polls p WHERE p.id = p_target_id AND p.closed_at IS NULL;
    IF v_term IS NULL OR NOT user_can_manage_term(v_term) THEN RETURN; END IF;
  ELSIF p_event = 'agenda_review' THEN
    SELECT a.session_id INTO v_session FROM agenda_items a WHERE a.id = p_target_id AND a.approval_status = 'pending';
  ELSIF p_event = 'agenda_reviewed' THEN
    SELECT a.session_id, s.term_id INTO v_session, v_term
    FROM agenda_items a JOIN sessions s ON s.id = a.session_id
    WHERE a.id = p_target_id AND a.approval_status <> 'pending';
    IF v_session IS NULL OR NOT user_is_term_kr(v_term) THEN RETURN; END IF;
  ELSE
    RAISE EXCEPTION 'unknown push event %', p_event;
  END IF;

  IF p_event IN ('vote_opened', 'session_opened', 'agenda_review') THEN
    IF v_session IS NULL OR NOT user_can_manage_session(v_session) THEN RETURN; END IF;
    SELECT s.term_id INTO v_term FROM sessions s WHERE s.id = v_session;
  END IF;

  INSERT INTO push_events (event, target_id, sent_by)
  VALUES (p_event, p_target_id, auth.uid())
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS v_claimed = ROW_COUNT;
  IF v_claimed = 0 THEN RETURN; END IF; -- already broadcast

  RETURN QUERY
  SELECT DISTINCT ps.endpoint, ps.p256dh, ps.auth
  FROM push_subscriptions ps
  JOIN mandates m ON m.profile_id = ps.profile_id
  WHERE m.term_id = v_term AND m.is_active = true AND ps.profile_id <> auth.uid()
    AND CASE p_event
          WHEN 'agenda_review' THEN m.role = 'auditor'
          WHEN 'agenda_reviewed' THEN m.role IN ('admin', 'chair')
            OR m.profile_id = (SELECT s.chaired_by FROM sessions s WHERE s.id = v_session)
          ELSE TRUE
        END
    -- A trial reaches only its participants (and the KR asked to review its agenda).
    AND (p_event = 'agenda_review'
      OR NOT EXISTS (SELECT 1 FROM sessions s WHERE s.id = v_session AND s.trial_seats IS NOT NULL)
      OR m.role IN ('admin', 'chair')
      OR EXISTS (SELECT 1 FROM session_rsvps r WHERE r.session_id = v_session AND r.mandate_id = m.id AND r.status = 'yes')
      OR EXISTS (SELECT 1 FROM attendance a WHERE a.session_id = v_session AND a.mandate_id = m.id AND a.status IN ('present', 'late')));
END;
$$;

-- Only a rehearsal can be deleted, by whoever runs it. The log keeps the trace.
CREATE OR REPLACE FUNCTION delete_trial_session(p_session_id UUID)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE v RECORD;
BEGIN
  SELECT s.title, s.trial_seats, o.org_id INTO v
  FROM sessions s JOIN organs o ON o.id = s.organ_id WHERE s.id = p_session_id;
  IF v.org_id IS NULL OR NOT user_can_manage_session(p_session_id) THEN RAISE EXCEPTION 'not_authorized'; END IF;
  IF v.trial_seats IS NULL THEN RAISE EXCEPTION 'not_a_trial'; END IF;
  INSERT INTO audit_log (org_id, actor_id, action, target_type, target_id, metadata)
  VALUES (v.org_id, auth.uid(), 'session.trial_deleted', 'session', p_session_id, jsonb_build_object('item', v.title));
  DELETE FROM sessions WHERE id = p_session_id;
END;
$$;
REVOKE ALL ON FUNCTION delete_trial_session(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION delete_trial_session(UUID) TO authenticated;
