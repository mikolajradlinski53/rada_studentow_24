-- RadaStudentów24 - Migration 063
--   1. A sitting can be moved, corrected or called off (new status 'cancelled').
--   2. Rights to a sitting end with the mandate, also for the person who chairs it.
--   3. Votes: a ballot can't slip in while the vote is being counted, one open vote at
--      a time, only in a sitting that is under way; candidates are fixed once written.
--   4. Smaller guards: presence, speaker queue, polls "without names", the log.
--   5. Reasons for absence and the public stream get functions of their own; the wide
--      read rules they replace go in 064, once the new code is live.

-- 1. Changing and calling off a sitting -------------------------------------
ALTER TABLE sessions DROP CONSTRAINT sessions_status_check;
ALTER TABLE sessions ADD CONSTRAINT sessions_status_check
  CHECK (status IN ('draft', 'scheduled', 'in_progress', 'closed', 'protocol_pending', 'archived', 'cancelled'));
ALTER TABLE sessions ADD COLUMN cancel_reason TEXT CHECK (char_length(cancel_reason) <= 300);

-- Through the API a sitting only moves forward; its date, place and name change in
-- change_session(), which leaves a trace and lets people know. Not SECURITY DEFINER:
-- it has to see the caller's role in current_user.
CREATE FUNCTION guard_session_update() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') THEN RETURN NEW; END IF;
  IF (NEW.kind, NEW.term_id, NEW.organ_id, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM (OLD.kind, OLD.term_id, OLD.organ_id, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'session_identity_read_only';
  END IF;
  IF (NEW.title, NEW.scheduled_at, NEW.location, NEW.mode, NEW.cancel_reason)
     IS DISTINCT FROM (OLD.title, OLD.scheduled_at, OLD.location, OLD.mode, OLD.cancel_reason) THEN
    RAISE EXCEPTION 'use_change_session';
  END IF;
  IF NEW.status <> OLD.status AND (OLD.status || '>' || NEW.status) NOT IN (
    'draft>scheduled', 'draft>in_progress', 'scheduled>in_progress', 'in_progress>protocol_pending', 'in_progress>closed',
    'protocol_pending>closed', 'protocol_pending>archived', 'closed>archived') THEN
    RAISE EXCEPTION 'session_status_order';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER sessions_guard_update BEFORE UPDATE ON sessions FOR EACH ROW EXECUTE FUNCTION guard_session_update();

-- Before the start only. Returns true when the date moved, so everyone answers "Będę" again.
CREATE FUNCTION change_session(p_session_id UUID, p_title TEXT, p_at TIMESTAMPTZ, p_location TEXT, p_mode TEXT)
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  s sessions%ROWTYPE; v_title TEXT := btrim(coalesce(p_title, '')); v_location TEXT := nullif(btrim(p_location), '');
  v_fields TEXT[] := '{}'; v_moved BOOLEAN;
BEGIN
  IF NOT user_can_manage_session(p_session_id) THEN RAISE EXCEPTION 'not_authorized'; END IF;
  SELECT * INTO s FROM sessions WHERE id = p_session_id FOR UPDATE;
  IF s.kind <> 'sitting' OR s.status NOT IN ('draft', 'scheduled') THEN RAISE EXCEPTION 'session_started'; END IF;
  IF v_title = '' OR char_length(v_title) > 300 THEN RAISE EXCEPTION 'title_required'; END IF;
  IF p_mode IS NULL OR p_mode NOT IN ('in_person', 'remote', 'hybrid') THEN RAISE EXCEPTION 'bad_mode'; END IF;
  v_moved := p_at IS DISTINCT FROM s.scheduled_at;
  IF p_at IS NULL OR (v_moved AND p_at < now()) THEN RAISE EXCEPTION 'date_in_past'; END IF;

  IF v_title <> s.title THEN v_fields := v_fields || 'nazwa'::text; END IF;
  IF v_moved THEN v_fields := v_fields || format('termin (był %s)', to_char(s.scheduled_at AT TIME ZONE 'Europe/Warsaw', 'DD.MM.YYYY HH24:MI')); END IF;
  IF v_location IS DISTINCT FROM s.location THEN v_fields := v_fields || 'miejsce'::text; END IF;
  IF p_mode <> s.mode THEN v_fields := v_fields || 'tryb'::text; END IF;
  IF v_fields = '{}' THEN RETURN FALSE; END IF;

  UPDATE sessions SET title = v_title, scheduled_at = p_at, location = v_location, mode = p_mode,
    -- as when a sitting is created: in the room the chair calls the roll
    attendance_mode = CASE WHEN p_mode = s.mode THEN attendance_mode WHEN p_mode = 'in_person' THEN 'chair' ELSE 'self' END
  WHERE id = p_session_id;
  DELETE FROM push_events WHERE target_id = p_session_id AND event = 'session_changed';
  IF v_moved THEN
    DELETE FROM push_events WHERE target_id = p_session_id AND event IN ('reminder_today', 'reminder_tomorrow');
    -- A trial notifies only those who said yes: it keeps the answers.
    IF s.trial_seats IS NULL THEN DELETE FROM session_rsvps WHERE session_id = p_session_id; END IF;
  END IF;
  INSERT INTO audit_log (org_id, actor_id, action, target_type, target_id, metadata)
  SELECT o.org_id, auth.uid(), 'session.changed', 'session', p_session_id, jsonb_build_object('item', s.title, 'fields', to_jsonb(v_fields))
  FROM organs o WHERE o.id = s.organ_id;
  RETURN v_moved AND s.trial_seats IS NULL;
END;
$$;

-- Calls a coming sitting off (with an optional reason for the council) or brings it back.
CREATE FUNCTION cancel_session(p_session_id UUID, p_cancel BOOLEAN, p_reason TEXT DEFAULT NULL)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE s sessions%ROWTYPE;
BEGIN
  IF NOT user_can_manage_session(p_session_id) THEN RAISE EXCEPTION 'not_authorized'; END IF;
  SELECT * INTO s FROM sessions WHERE id = p_session_id FOR UPDATE;
  IF s.kind <> 'sitting' OR p_cancel IS NULL
     OR (p_cancel AND s.status NOT IN ('draft', 'scheduled')) OR (NOT p_cancel AND s.status <> 'cancelled') THEN
    RAISE EXCEPTION 'wrong_step';
  END IF;
  UPDATE sessions SET status = CASE WHEN p_cancel THEN 'cancelled' ELSE 'scheduled' END,
    cancel_reason = CASE WHEN p_cancel THEN nullif(btrim(p_reason), '') END
  WHERE id = p_session_id;
  DELETE FROM push_events WHERE target_id = p_session_id
    AND event IN ('session_changed', 'session_cancelled', 'reminder_today', 'reminder_tomorrow');
  INSERT INTO audit_log (org_id, actor_id, action, target_type, target_id, metadata)
  SELECT o.org_id, auth.uid(), CASE WHEN p_cancel THEN 'session.cancelled' ELSE 'session.restored' END, 'session', p_session_id,
         jsonb_strip_nulls(jsonb_build_object('item', s.title, 'note', CASE WHEN p_cancel THEN nullif(btrim(p_reason), '') END))
  FROM organs o WHERE o.id = s.organ_id;
END;
$$;

-- New order of a sitting's agenda, given as all its items. Runs with the caller's rights.
CREATE FUNCTION order_agenda(p_session_id UUID, p_item_ids UUID[])
RETURNS VOID LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF NOT user_can_manage_session(p_session_id) THEN RAISE EXCEPTION 'not_authorized'; END IF;
  IF (SELECT array_agg(a.id ORDER BY a.id) FROM agenda_items a WHERE a.session_id = p_session_id)
     IS DISTINCT FROM (SELECT array_agg(x ORDER BY x) FROM unnest(p_item_ids) x) THEN
    RAISE EXCEPTION 'agenda_changed_meanwhile';
  END IF;
  UPDATE agenda_items a SET position = x.n
  FROM unnest(p_item_ids) WITH ORDINALITY x(id, n) WHERE a.id = x.id AND a.position <> x.n;
END;
$$;

-- A sitting that is off can come back, so its agenda still answers to the KR.
CREATE OR REPLACE FUNCTION agenda_approval()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path = public
AS $$
DECLARE v_status TEXT; v_term UUID; v_gate BOOLEAN;
BEGIN
  -- Only review_agenda_item() (or the service role / migrations) may set the decision.
  IF TG_OP = 'UPDATE' AND current_user IN ('authenticated', 'anon')
     AND coalesce(current_setting('rada.agenda_review', true), '') <> 'on'
     AND (NEW.approval_status, NEW.approval_note, NEW.reviewed_by, NEW.reviewed_at)
         IS DISTINCT FROM (OLD.approval_status, OLD.approval_note, OLD.reviewed_by, OLD.reviewed_at) THEN
    RAISE EXCEPTION 'approval_by_kr_only';
  END IF;
  IF coalesce(current_setting('rada.agenda_review', true), '') = 'on' THEN RETURN NEW; END IF;

  SELECT s.status, s.term_id INTO v_status, v_term FROM sessions s WHERE s.id = NEW.session_id;
  v_gate := v_status IN ('draft', 'scheduled', 'cancelled') AND term_has_kr(v_term);
  IF TG_OP = 'INSERT' THEN
    NEW.approval_status := CASE WHEN v_gate THEN 'pending' ELSE 'approved' END;
    NEW.approval_note := NULL; NEW.reviewed_by := NULL; NEW.reviewed_at := NULL;
  ELSIF v_gate AND (NEW.title, NEW.item_type, NEW.vote_type, NEW.vote_question, NEW.description)
                    IS DISTINCT FROM (OLD.title, OLD.item_type, OLD.vote_type, OLD.vote_question, OLD.description) THEN
    NEW.approval_status := 'pending';
    NEW.reviewed_by := NULL; NEW.reviewed_at := NULL;
    PERFORM forget_agenda_push(NEW.id);
  END IF;
  RETURN NEW;
END;
$$;

-- 2. Rights end with the mandate -------------------------------------------
CREATE OR REPLACE FUNCTION user_can_manage_session(p_session_id UUID)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT is_platform_admin() OR (EXISTS (
    SELECT 1 FROM sessions s JOIN mandates m ON m.term_id = s.term_id
    WHERE s.id = p_session_id AND m.profile_id = auth.uid() AND m.is_active
      AND (m.role IN ('admin', 'chair') OR s.chaired_by = m.profile_id)
  ) AND mfa_ok());
$$;

CREATE OR REPLACE FUNCTION user_can_write_protocol(p_session_id UUID)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT user_can_manage_session(p_session_id) OR (EXISTS (
    SELECT 1 FROM sessions s JOIN mandates m ON m.term_id = s.term_id
    WHERE s.id = p_session_id AND m.profile_id = auth.uid() AND m.is_active
      AND (m.role = 'secretary' OR s.protocol_by = m.profile_id)
  ) AND mfa_ok());
$$;

CREATE OR REPLACE FUNCTION next_resolution_number(p_term_id UUID)
RETURNS INT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_next INT;
BEGIN
  IF NOT user_can_manage_term(p_term_id) AND NOT EXISTS (
    SELECT 1 FROM sessions s WHERE s.term_id = p_term_id AND s.chaired_by = auth.uid() AND user_can_manage_session(s.id)
  ) THEN
    RAISE EXCEPTION 'not_authorized';
  END IF;
  UPDATE terms SET resolution_counter = resolution_counter + 1 WHERE id = p_term_id RETURNING resolution_counter INTO v_next;
  RETURN v_next;
END;
$$;

-- 3. Votes -------------------------------------------------------------------
-- The vote is locked first in every function that writes it. Before, a ballot sent while
-- the chair was ending the vote was accepted but could be missing from the result.
CREATE OR REPLACE FUNCTION cast_ballot(p_vote_id uuid, p_mandate_id uuid, p_choice text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public
AS $$
DECLARE v_type TEXT; v_status TEXT; v_term UUID; v_closes TIMESTAMPTZ;
BEGIN
  IF p_choice NOT IN ('for', 'against', 'abstain') THEN RAISE EXCEPTION 'invalid_choice'; END IF;

  SELECT v.vote_type, v.status, s.term_id, v.closes_at INTO v_type, v_status, v_term, v_closes
  FROM votes v JOIN sessions s ON s.id = v.session_id WHERE v.id = p_vote_id
  FOR NO KEY UPDATE OF v;
  IF v_type IS NULL THEN RAISE EXCEPTION 'vote_not_found'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM mandates m
    WHERE m.id = p_mandate_id AND m.profile_id = auth.uid() AND m.is_active AND m.term_id = v_term
  ) THEN
    RAISE EXCEPTION 'not_authorized';
  END IF;
  IF v_status IS DISTINCT FROM 'open' OR (v_closes IS NOT NULL AND v_closes <= now()) THEN
    RAISE EXCEPTION 'vote_not_open';
  END IF;

  IF v_type = 'open' THEN
    -- Named vote: stored with the person, revealed to the room at close.
    INSERT INTO ballots (vote_id, mandate_id, choice) VALUES (p_vote_id, p_mandate_id, p_choice);
  ELSE
    -- Secret: (1) receipt = "this mandate has voted" (unique -> no double vote),
    -- (2) bump an unreadable counter. The choice is never stored with a person.
    INSERT INTO secret_ballot_receipts (vote_id, mandate_id) VALUES (p_vote_id, p_mandate_id);
    INSERT INTO secret_tallies (vote_id, votes_for, votes_against, votes_abstain)
    VALUES (p_vote_id, (p_choice = 'for')::int, (p_choice = 'against')::int, (p_choice = 'abstain')::int)
    ON CONFLICT (vote_id) DO UPDATE SET
      votes_for     = secret_tallies.votes_for     + (p_choice = 'for')::int,
      votes_against = secret_tallies.votes_against + (p_choice = 'against')::int,
      votes_abstain = secret_tallies.votes_abstain + (p_choice = 'abstain')::int;
  END IF;
  -- Turnout for every vote type (and the realtime nudge for everyone watching).
  UPDATE votes SET secret_cast_count = secret_cast_count + 1 WHERE id = p_vote_id;
END;
$$;

CREATE OR REPLACE FUNCTION cast_election_ballots(p_vote_id uuid, p_mandate_id uuid, p_candidate_ids uuid[])
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public
AS $$
DECLARE v_kind TEXT; v_status TEXT; v_seats INT; v_n INT; v_term UUID; v_closes TIMESTAMPTZ;
BEGIN
  SELECT v.vote_kind, v.status, v.seats, s.term_id, v.closes_at INTO v_kind, v_status, v_seats, v_term, v_closes
  FROM votes v JOIN sessions s ON s.id = v.session_id WHERE v.id = p_vote_id
  FOR NO KEY UPDATE OF v;
  IF NOT EXISTS (
    SELECT 1 FROM mandates m WHERE m.id = p_mandate_id AND m.profile_id = auth.uid() AND m.is_active AND m.term_id = v_term
  ) THEN
    RAISE EXCEPTION 'not_authorized';
  END IF;
  IF v_kind IS DISTINCT FROM 'election' THEN RAISE EXCEPTION 'not_election'; END IF;
  IF v_status IS DISTINCT FROM 'open' OR (v_closes IS NOT NULL AND v_closes <= now()) THEN RAISE EXCEPTION 'vote_not_open'; END IF;
  v_n := coalesce(array_length(p_candidate_ids, 1), 0);
  IF v_n < 1 OR v_n > v_seats THEN RAISE EXCEPTION 'invalid_selection'; END IF;
  IF (SELECT count(DISTINCT x) FROM unnest(p_candidate_ids) x) <> v_n THEN RAISE EXCEPTION 'duplicate_candidate'; END IF;
  IF EXISTS (
    SELECT 1 FROM unnest(p_candidate_ids) x
    WHERE NOT EXISTS (SELECT 1 FROM vote_candidates vc WHERE vc.id = x AND vc.vote_id = p_vote_id)
  ) THEN
    RAISE EXCEPTION 'bad_candidate';
  END IF;

  INSERT INTO secret_ballot_receipts (vote_id, mandate_id) VALUES (p_vote_id, p_mandate_id);
  INSERT INTO candidate_tallies (candidate_id, vote_id, votes)
  SELECT x, p_vote_id, 1 FROM unnest(p_candidate_ids) x
  ON CONFLICT (candidate_id) DO UPDATE SET votes = candidate_tallies.votes + 1;
  UPDATE votes SET secret_cast_count = secret_cast_count + 1 WHERE id = p_vote_id;
END;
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
  IF NOT mfa_ok() OR NOT EXISTS (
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

CREATE OR REPLACE FUNCTION announce_vote_results(p_vote_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public
AS $$
DECLARE v RECORD; p RECORD; v_name TEXT;
BEGIN
  SELECT x.session_id, x.status, x.results_announced_at, o.org_id
    INTO v FROM votes x JOIN sessions s ON s.id = x.session_id JOIN organs o ON o.id = s.organ_id
    WHERE x.id = p_vote_id
    FOR NO KEY UPDATE OF x;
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

CREATE OR REPLACE FUNCTION tally_vote(p_vote_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public
AS $$
DECLARE v RECORD; v_hold BOOLEAN; t RECORD;
BEGIN
  SELECT x.session_id, x.status, x.floor_request_id, s.kind AS session_kind, s.term_id
    INTO v FROM votes x JOIN sessions s ON s.id = x.session_id WHERE x.id = p_vote_id
    FOR NO KEY UPDATE OF x;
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

-- Two thirds of no votes at all is not a majority.
CREATE OR REPLACE FUNCTION compute_vote_tally(p_vote_id uuid, OUT o_for integer, OUT o_against integer, OUT o_abstain integer, OUT o_present integer, OUT o_result text)
 RETURNS record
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
      WHEN 'two_thirds' THEN o_result := CASE WHEN o_for > 0 AND o_for >= CEIL(v_total * 2.0 / 3) THEN 'passed' ELSE 'rejected' END;
      ELSE o_result := CASE WHEN o_for > o_against THEN 'passed'
                            WHEN o_for = o_against AND o_for > 0 THEN 'tie'
                            ELSE 'rejected' END;
    END CASE;
  END IF;
END;
$$;

CREATE UNIQUE INDEX votes_one_open_per_session ON votes (session_id) WHERE status = 'open';

CREATE OR REPLACE FUNCTION guard_vote_integrity()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path = public
AS $$
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status IS DISTINCT FROM 'open'
       OR coalesce(NEW.votes_for, 0) <> 0 OR coalesce(NEW.votes_against, 0) <> 0 OR coalesce(NEW.votes_abstain, 0) <> 0
       OR coalesce(NEW.secret_cast_count, 0) <> 0 OR NEW.result IS NOT NULL
       OR NEW.results_announced_at IS NOT NULL OR NEW.announced_by IS NOT NULL
       OR NEW.deciding_vote IS NOT NULL OR NEW.deciding_by IS NOT NULL THEN
      RAISE EXCEPTION 'vote_must_start_open_and_empty';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM sessions s WHERE s.id = NEW.session_id AND s.status = 'in_progress') THEN
      RAISE EXCEPTION 'session_not_live';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'closed' THEN
    RAISE EXCEPTION 'vote_closed_is_final';
  END IF;
  -- Ending a vote goes through tally_vote() (it may hold the result for the KR).
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'use_tally_vote_to_close';
  END IF;
  -- What people are voting on stays as they saw it.
  IF NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'vote_results_read_only';
  END IF;
  RETURN NEW;
END;
$$;

-- Names on the ballot paper: written once, before the first ballot.
CREATE FUNCTION guard_vote_candidate() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') THEN RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END; END IF;
  IF TG_OP <> 'INSERT' OR NOT EXISTS (
    SELECT 1 FROM votes v WHERE v.id = NEW.vote_id AND v.status = 'open' AND v.vote_kind = 'election' AND v.secret_cast_count = 0
  ) THEN
    RAISE EXCEPTION 'candidates_fixed';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER vote_candidates_guard BEFORE INSERT OR UPDATE OR DELETE ON vote_candidates FOR EACH ROW EXECUTE FUNCTION guard_vote_candidate();

-- A sitting can't end over an open vote: it would stay open for good.
CREATE OR REPLACE FUNCTION guard_session_close()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public
AS $$
BEGIN
  IF OLD.status = 'in_progress' AND NEW.status IS DISTINCT FROM 'in_progress'
     AND EXISTS (SELECT 1 FROM votes v WHERE v.session_id = NEW.id AND v.status = 'closed' AND v.results_announced_at IS NULL) THEN
    RAISE EXCEPTION 'results_not_announced';
  END IF;
  IF OLD.status = 'in_progress' AND NEW.status IS DISTINCT FROM 'in_progress'
     AND EXISTS (SELECT 1 FROM votes v WHERE v.session_id = NEW.id AND v.status = 'open') THEN
    RAISE EXCEPTION 'vote_still_open';
  END IF;
  RETURN NEW;
END;
$$;

-- 4. Smaller guards -----------------------------------------------------------
-- Confirming one's own presence and asking for the floor: while the sitting is under way.
DROP POLICY attendance_upsert ON attendance;
CREATE POLICY attendance_upsert ON attendance FOR INSERT WITH CHECK (
  user_can_manage_session(session_id) OR (mfa_ok() AND EXISTS (
    SELECT 1 FROM mandates m JOIN sessions s ON s.term_id = m.term_id
    WHERE m.id = attendance.mandate_id AND m.profile_id = auth.uid() AND m.is_active AND is_voting_role(m.role)
      AND s.id = attendance.session_id AND s.attendance_mode = 'self' AND s.status = 'in_progress')));
DROP POLICY attendance_update ON attendance;
CREATE POLICY attendance_update ON attendance FOR UPDATE USING (
  user_can_manage_session(session_id) OR (mfa_ok() AND EXISTS (
    SELECT 1 FROM mandates m JOIN sessions s ON s.term_id = m.term_id
    WHERE m.id = attendance.mandate_id AND m.profile_id = auth.uid() AND m.is_active AND is_voting_role(m.role)
      AND s.id = attendance.session_id AND s.attendance_mode = 'self' AND s.status = 'in_progress')));
DROP POLICY floor_insert ON floor_requests;
CREATE POLICY floor_insert ON floor_requests FOR INSERT WITH CHECK (mfa_ok() AND EXISTS (
  SELECT 1 FROM mandates m JOIN sessions s ON s.term_id = m.term_id
  WHERE m.id = floor_requests.mandate_id AND m.profile_id = auth.uid() AND m.is_active
    AND s.id = floor_requests.session_id AND s.status = 'in_progress'));

-- The log: a role held in an earlier term gives nothing.
DROP POLICY audit_read ON audit_log;
CREATE POLICY audit_read ON audit_log FOR SELECT TO authenticated USING (
  user_can_manage_org(org_id) OR EXISTS (
    SELECT 1 FROM terms t JOIN organs o ON o.id = t.organ_id
    WHERE o.org_id = audit_log.org_id AND t.is_active AND user_is_term_kr(t.id)));

-- "Bez nazwisk" is a promise to people who have already answered.
CREATE FUNCTION guard_poll() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF current_user IN ('authenticated', 'anon') AND (OLD.hide_names AND NOT NEW.hide_names OR NEW.term_id <> OLD.term_id) THEN
    RAISE EXCEPTION 'poll_names_hidden';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER polls_guard BEFORE UPDATE ON polls FOR EACH ROW EXECUTE FUNCTION guard_poll();

-- Options stay as they were once somebody has answered. poll_has_answers() sees what
-- the row rules hide in a poll without names.
CREATE FUNCTION poll_has_answers(p_poll_id UUID)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM poll_answers a JOIN polls p ON p.id = a.poll_id WHERE p.id = p_poll_id AND user_in_term(p.term_id));
$$;
CREATE FUNCTION guard_poll_option() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF current_user IN ('authenticated', 'anon') AND (poll_has_answers(CASE WHEN TG_OP = 'INSERT' THEN NEW.poll_id ELSE OLD.poll_id END)
     OR (TG_OP = 'UPDATE' AND NEW.poll_id <> OLD.poll_id)) THEN
    RAISE EXCEPTION 'poll_answered';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;
CREATE TRIGGER poll_options_guard BEFORE INSERT OR UPDATE OR DELETE ON poll_options FOR EACH ROW EXECUTE FUNCTION guard_poll_option();

CREATE OR REPLACE FUNCTION claim_push_broadcast(p_event text, p_target_id uuid)
 RETURNS TABLE(sub_endpoint text, sub_p256dh text, sub_auth text)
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
  ELSIF p_event IN ('session_changed', 'session_cancelled') THEN
    SELECT s.id INTO v_session FROM sessions s WHERE s.id = p_target_id AND s.kind = 'sitting'
      AND s.status = CASE p_event WHEN 'session_changed' THEN 'scheduled' ELSE 'cancelled' END;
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

  IF p_event IN ('vote_opened', 'session_opened', 'session_changed', 'session_cancelled', 'agenda_review') THEN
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

-- The public page says that a sitting is off, without the reason.
CREATE OR REPLACE FUNCTION public_portal(p_slug text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path = public
AS $$
DECLARE g organizations%ROWTYPE;
BEGIN
  SELECT * INTO g FROM organizations WHERE slug = p_slug;
  IF g.id IS NULL OR g.portal_sections = '{}' THEN RETURN NULL; END IF;

  RETURN jsonb_build_object(
    'name', g.name,
    'sittings', CASE WHEN 'sittings' = ANY (g.portal_sections) THEN (
      SELECT coalesce(jsonb_agg(jsonb_build_object('id', q.id, 'title', q.title, 'at', q.scheduled_at, 'status', q.status,
        -- a forgotten sitting from last month is not "upcoming"
        'upcoming', q.status = 'in_progress' OR (q.status IN ('scheduled', 'cancelled') AND q.scheduled_at > now() - interval '12 hours'),
        'location', public_location(q.location, q.mode), 'stream', q.stream_url IS NOT NULL) ORDER BY q.scheduled_at DESC), '[]'::jsonb)
      FROM (
        SELECT s.* FROM sessions s JOIN organs o ON o.id = s.organ_id
        WHERE o.org_id = g.id AND s.kind = 'sitting' AND s.trial_seats IS NULL AND s.status <> 'draft'
        ORDER BY s.scheduled_at DESC LIMIT 30) q) END,
    'members', CASE WHEN 'members' = ANY (g.portal_sections) THEN (
      SELECT coalesce(jsonb_agg(jsonb_build_object('name', p.full_name, 'role', m.role) ORDER BY p.full_name), '[]'::jsonb)
      FROM mandates m JOIN terms t ON t.id = m.term_id JOIN organs o ON o.id = t.organ_id JOIN profiles p ON p.id = m.profile_id
      WHERE o.org_id = g.id AND t.is_active AND m.is_active AND m.role IN ('chair', 'member', 'secretary', 'auditor')) END
  );
END;
$$;

CREATE OR REPLACE FUNCTION public_petitions(p_slug text, p_id uuid DEFAULT NULL::uuid, p_token uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path = public
AS $$
  SELECT jsonb_build_object('name', g.name, 'petitions', (
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'id', p.id, 'title', p.title, 'body', p.body, 'status', p.status, 'answer', p.answer, 'published_at', p.published_at,
      'supports', p.supports,
      'supported', p_token IS NOT NULL AND EXISTS (SELECT 1 FROM petition_supports x WHERE x.petition_id = p.id
        AND x.token_hash = encode(sha256(convert_to(p.id::text || p_token::text, 'UTF8')), 'hex')),
      'sitting', CASE WHEN 'sittings' = ANY (g.portal_sections) THEN (
        SELECT jsonb_build_object('id', s.id, 'title', s.title, 'at', s.scheduled_at) FROM sessions s
        WHERE s.id = p.session_id AND s.kind = 'sitting' AND s.trial_seats IS NULL AND s.status NOT IN ('draft', 'cancelled')) END
    ) ORDER BY p.status = 'answered', p.supports DESC, p.published_at DESC), '[]'::jsonb)
    FROM (
      SELECT q.*, (SELECT count(*) FROM petition_supports x WHERE x.petition_id = q.id)::int AS supports FROM petitions q
      WHERE q.org_id = g.id AND q.status IN ('published', 'answered') AND (p_id IS NULL OR q.id = p_id)
      ORDER BY q.published_at DESC LIMIT 100) p))
  FROM organizations g WHERE g.slug = p_slug AND 'petitions' = ANY (g.portal_sections);
$$;

-- 5. ---------------------------------------------------------------------------
-- Answers "Będę / Nie będę". The reason for an absence goes to the chair and its author only.
CREATE FUNCTION session_rsvp_list(p_session_id UUID)
RETURNS TABLE (session_id UUID, mandate_id UUID, status TEXT, note TEXT, updated_at TIMESTAMPTZ)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT r.session_id, r.mandate_id, r.status,
         CASE WHEN m.profile_id = auth.uid() OR user_can_manage_session(p_session_id) THEN r.note END, r.updated_at
  FROM session_rsvps r JOIN mandates m ON m.id = r.mandate_id
  JOIN sessions s ON s.id = r.session_id JOIN organs o ON o.id = s.organ_id
  WHERE r.session_id = p_session_id AND user_has_org_access(o.org_id);
$$;

-- What the public transmission page needs of a sitting: no place, no meeting link.
CREATE FUNCTION public_stream(p_session_id UUID)
RETURNS JSONB LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT jsonb_build_object('title', s.title, 'scheduled_at', s.scheduled_at, 'status', s.status, 'stream_url', s.stream_url)
  FROM sessions s WHERE s.id = p_session_id AND s.kind = 'sitting' AND s.stream_url IS NOT NULL;
$$;

-- Moved to protocol_notes in 062; empty and unused since.
ALTER TABLE agenda_items DROP COLUMN discussion_notes;

REVOKE ALL ON FUNCTION guard_session_update(), guard_vote_candidate(), guard_poll(), guard_poll_option() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION change_session(UUID, TEXT, TIMESTAMPTZ, TEXT, TEXT), cancel_session(UUID, BOOLEAN, TEXT),
  order_agenda(UUID, UUID[]), session_rsvp_list(UUID), poll_has_answers(UUID), public_stream(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION change_session(UUID, TEXT, TIMESTAMPTZ, TEXT, TEXT), cancel_session(UUID, BOOLEAN, TEXT),
  order_agenda(UUID, UUID[]), session_rsvp_list(UUID), poll_has_answers(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public_stream(UUID) TO anon, authenticated;
