-- RadaStudentów24 - Migration 062
--   1. Elections need a quorum like every other vote: without it nobody is elected
--      (votes.result = 'no_quorum'; a valid election keeps result NULL, who won is in
--      src/lib/election.ts).
--   2. A protocol is visible to the council only when approved or published. The
--      protokolant's notes leave agenda_items, whose rows go to every councillor.
--   3. A circular vote is created whole or not at all.

-- 1. ------------------------------------------------------------------
ALTER TABLE vote_pending_results ALTER COLUMN result DROP NOT NULL;

CREATE OR REPLACE FUNCTION compute_vote_tally(p_vote_id UUID,
  OUT o_for INT, OUT o_against INT, OUT o_abstain INT, OUT o_present INT, OUT o_result TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_total INT; v_type TEXT; v_threshold TEXT; v_session_id UUID; v_kind TEXT; v_vote_kind TEXT; v_cast INT;
  v_quorum JSONB; v_has_quorum BOOLEAN;
BEGIN
  SELECT v.threshold, v.session_id, s.kind, v.vote_type, v.vote_kind, v.secret_cast_count
    INTO v_threshold, v_session_id, v_kind, v_type, v_vote_kind, v_cast
  FROM votes v JOIN sessions s ON s.id = v.session_id WHERE v.id = p_vote_id;

  IF v_vote_kind = 'election' THEN
    o_for := 0; o_against := 0; o_abstain := 0;
    v_total := v_cast;
  ELSE
    IF v_type = 'secret' THEN
      SELECT coalesce(t.votes_for, 0), coalesce(t.votes_against, 0), coalesce(t.votes_abstain, 0)
      INTO o_for, o_against, o_abstain
      FROM (SELECT 1) one LEFT JOIN secret_tallies t ON t.vote_id = p_vote_id;
    ELSE
      SELECT COUNT(*) FILTER (WHERE choice = 'for'), COUNT(*) FILTER (WHERE choice = 'against'), COUNT(*) FILTER (WHERE choice = 'abstain')
      INTO o_for, o_against, o_abstain
      FROM ballots WHERE vote_id = p_vote_id;
    END IF;
    v_total := o_for + o_against + o_abstain;
  END IF;

  v_quorum := calculate_quorum(v_session_id);
  IF v_kind = 'circular' THEN
    o_present := v_total;
    v_has_quorum := v_total >= (v_quorum->>'required')::INT;
  ELSE
    o_present := (v_quorum->>'present')::INT;
    v_has_quorum := (v_quorum->>'has_quorum')::BOOLEAN;
  END IF;

  IF NOT v_has_quorum THEN
    o_result := 'no_quorum';
  ELSIF v_vote_kind = 'election' THEN
    o_result := NULL;
  ELSE
    CASE v_threshold
      WHEN 'absolute_majority' THEN o_result := CASE WHEN o_for > (o_present / 2.0) THEN 'passed' ELSE 'rejected' END;
      WHEN 'two_thirds' THEN o_result := CASE WHEN o_for >= CEIL(v_total * 2.0 / 3) THEN 'passed' ELSE 'rejected' END;
      ELSE o_result := CASE WHEN o_for > o_against THEN 'passed'
                            WHEN o_for = o_against AND o_for > 0 THEN 'tie'
                            ELSE 'rejected' END;
    END CASE;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION tally_vote(p_vote_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE v RECORD; v_hold BOOLEAN; t RECORD;
BEGIN
  SELECT x.session_id, x.status, x.floor_request_id, s.kind AS session_kind, s.term_id
    INTO v FROM votes x JOIN sessions s ON s.id = x.session_id WHERE x.id = p_vote_id;
  IF v.session_id IS NULL THEN RAISE EXCEPTION 'vote_not_found'; END IF;
  IF NOT user_can_manage_session(v.session_id) THEN RAISE EXCEPTION 'not_authorized'; END IF;
  IF v.status IS DISTINCT FROM 'open' THEN RAISE EXCEPTION 'vote_not_open'; END IF;

  v_hold := session_has_scrutineers(v.session_id)
    OR EXISTS (SELECT 1 FROM mandates m WHERE m.term_id = v.term_id AND m.is_active AND m.role = 'auditor');

  IF v.session_kind = 'circular' OR v.floor_request_id IS NOT NULL OR NOT v_hold THEN
    PERFORM tally_vote_core(p_vote_id);
    RETURN;
  END IF;

  SELECT * INTO t FROM compute_vote_tally(p_vote_id);
  INSERT INTO vote_pending_results (vote_id, votes_for, votes_against, votes_abstain, total_eligible, result)
  VALUES (p_vote_id, t.o_for, t.o_against, t.o_abstain, t.o_present, t.o_result)
  ON CONFLICT (vote_id) DO UPDATE SET votes_for = EXCLUDED.votes_for, votes_against = EXCLUDED.votes_against,
    votes_abstain = EXCLUDED.votes_abstain, total_eligible = EXCLUDED.total_eligible, result = EXCLUDED.result, computed_at = now();
  UPDATE votes SET status = 'closed', closed_at = now() WHERE id = p_vote_id;
END;
$$;

CREATE OR REPLACE FUNCTION announce_vote_results(p_vote_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE v RECORD; p RECORD; v_name TEXT;
BEGIN
  SELECT x.session_id, x.status, x.results_announced_at, o.org_id
    INTO v FROM votes x JOIN sessions s ON s.id = x.session_id JOIN organs o ON o.id = s.organ_id
    WHERE x.id = p_vote_id;
  IF v.session_id IS NULL THEN RAISE EXCEPTION 'vote_not_found'; END IF;
  IF NOT user_is_session_auditor(v.session_id) THEN RAISE EXCEPTION 'not_authorized'; END IF;
  IF v.status IS DISTINCT FROM 'closed' THEN RAISE EXCEPTION 'vote_not_closed'; END IF;
  IF v.results_announced_at IS NOT NULL THEN RAISE EXCEPTION 'already_announced'; END IF;

  SELECT * INTO p FROM vote_pending_results WHERE vote_id = p_vote_id;
  IF p.vote_id IS NULL THEN RAISE EXCEPTION 'no_pending_result'; END IF;
  UPDATE votes SET votes_for = p.votes_for, votes_against = p.votes_against, votes_abstain = p.votes_abstain,
    total_eligible = p.total_eligible, result = p.result
  WHERE id = p_vote_id;
  DELETE FROM vote_pending_results WHERE vote_id = p_vote_id;
  UPDATE votes SET results_announced_at = now(), announced_by = auth.uid() WHERE id = p_vote_id;

  SELECT coalesce(nullif(k.full_name, ''), pr.full_name) INTO v_name
  FROM profiles pr LEFT JOIN session_scrutineers k ON k.session_id = v.session_id AND k.profile_id = pr.id
  WHERE pr.id = auth.uid();
  INSERT INTO audit_log (org_id, actor_id, action, target_type, target_id, metadata)
  VALUES (v.org_id, auth.uid(), 'vote.announced', 'vote', p_vote_id,
          CASE WHEN v_name IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('by', v_name) END);
END;
$$;

-- 2. ------------------------------------------------------------------
DROP POLICY IF EXISTS "protocol_read" ON protocols;
CREATE POLICY "protocol_read" ON protocols FOR SELECT USING (
  user_can_write_protocol(session_id)
  OR (status IN ('approved', 'published') AND EXISTS (
    SELECT 1 FROM sessions s JOIN organs o ON o.id = s.organ_id
    WHERE s.id = session_id AND user_has_org_access(o.org_id)))
);

CREATE TABLE IF NOT EXISTS protocol_notes (
  agenda_item_id UUID PRIMARY KEY REFERENCES agenda_items(id) ON DELETE CASCADE,
  session_id     UUID NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  body           TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_protocol_notes_session ON protocol_notes(session_id);
ALTER TABLE protocol_notes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON protocol_notes FROM PUBLIC, anon, authenticated;
GRANT SELECT ON protocol_notes TO authenticated; -- written by set_item_notes() only
DROP POLICY IF EXISTS "protocol_notes_read" ON protocol_notes;
CREATE POLICY "protocol_notes_read" ON protocol_notes FOR SELECT USING (user_can_write_protocol(session_id));

INSERT INTO protocol_notes (agenda_item_id, session_id, body)
SELECT id, session_id, discussion_notes FROM agenda_items WHERE discussion_notes IS NOT NULL
ON CONFLICT DO NOTHING;
UPDATE agenda_items SET discussion_notes = NULL WHERE discussion_notes IS NOT NULL;

CREATE OR REPLACE FUNCTION set_item_notes(p_item_id UUID, p_notes TEXT)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE v_session UUID; v_body TEXT := nullif(btrim(left(p_notes, 20000)), '');
BEGIN
  SELECT session_id INTO v_session FROM agenda_items WHERE id = p_item_id;
  IF v_session IS NULL THEN RAISE EXCEPTION 'item_not_found'; END IF;
  IF NOT user_can_write_protocol(v_session) THEN RAISE EXCEPTION 'not_authorized'; END IF;
  IF v_body IS NULL THEN
    DELETE FROM protocol_notes WHERE agenda_item_id = p_item_id;
  ELSE
    INSERT INTO protocol_notes (agenda_item_id, session_id, body) VALUES (p_item_id, v_session, v_body)
    ON CONFLICT (agenda_item_id) DO UPDATE SET body = EXCLUDED.body;
  END IF;
END;
$$;

-- 3. ------------------------------------------------------------------
-- SECURITY INVOKER: the ordinary policies and triggers decide, as for any insert.
CREATE OR REPLACE FUNCTION create_circular_vote(p_slug TEXT, p_title TEXT, p_body TEXT, p_secret BOOLEAN, p_closes_at TIMESTAMPTZ)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  t RECORD; v_title TEXT := btrim(coalesce(p_title, ''));
  v_session UUID := gen_random_uuid(); v_item UUID := gen_random_uuid(); v_vote UUID := gen_random_uuid();
  v_type TEXT := CASE WHEN p_secret THEN 'secret' ELSE 'open' END;
BEGIN
  IF v_title = '' THEN RAISE EXCEPTION 'title_required'; END IF;
  IF p_closes_at IS NULL OR p_closes_at < now() + interval '5 minutes' THEN RAISE EXCEPTION 'deadline_too_soon'; END IF;
  SELECT x.id, x.organ_id INTO t
  FROM terms x JOIN organs o ON o.id = x.organ_id JOIN organizations g ON g.id = o.org_id
  WHERE g.slug = p_slug AND x.is_active LIMIT 1;
  IF t.id IS NULL OR NOT user_can_manage_term(t.id) THEN RAISE EXCEPTION 'not_authorized'; END IF;

  INSERT INTO sessions (id, organ_id, term_id, kind, title, session_type, mode, attendance_mode,
                        scheduled_at, opened_at, status, chaired_by, created_by)
  VALUES (v_session, t.organ_id, t.id, 'circular', v_title, 'extraordinary', 'remote', 'self',
          now(), now(), 'in_progress', auth.uid(), auth.uid());
  INSERT INTO agenda_items (id, session_id, position, title, item_type, description, status)
  VALUES (v_item, v_session, 1, v_title, 'resolution', nullif(btrim(p_body), ''), 'in_progress');
  INSERT INTO votes (id, session_id, agenda_item_id, title, vote_type, vote_kind, status, opened_at, closes_at)
  VALUES (v_vote, v_session, v_item, 'Głosowanie: ' || v_title, v_type, 'motion', 'open', now(), p_closes_at);
  PERFORM log_audit('vote.opened', 'vote', v_vote, jsonb_build_object('circular', true, 'vote_type', v_type));
  RETURN jsonb_build_object('session', v_session, 'vote', v_vote);
END;
$$;
REVOKE ALL ON FUNCTION create_circular_vote(TEXT, TEXT, TEXT, BOOLEAN, TIMESTAMPTZ) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION create_circular_vote(TEXT, TEXT, TEXT, BOOLEAN, TIMESTAMPTZ) TO authenticated;
