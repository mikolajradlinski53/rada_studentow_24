-- RadaStudentów24 — Migration 045: findings of the end-to-end walkthrough
--
--   * Realtime: floor requests and election candidates now travel WITH their row
--     (events 'floor_request', 'vote_candidate'). Phones update the queue / the
--     ballot straight from the message instead of every phone refetching the
--     whole sitting (7+ queries) on each "Zabierz głos". Candidates used to reach
--     the phones 2-3 s after an election opened; now with the vote itself.
--     Both rows are readable by every member of the org anyway (no choices, no
--     ballots). Older clients treat the new event names as "changed" and refetch.
--   * announce_vote_results: the audit entry carries the announcer's name - a
--     guest of the committee has no profile the KR can read, the log said "System".
--   * The agenda of a finished sitting is a record: items can't be added,
--     removed, renamed or have their vote type / question changed (notes and
--     status still can, the protocol uses them).

CREATE OR REPLACE FUNCTION broadcast_change()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE r RECORD; v_sid UUID; v_payload JSONB;
BEGIN
  r := CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  v_payload := jsonb_build_object('table', TG_TABLE_NAME, 'op', TG_OP);

  IF TG_TABLE_NAME = 'votes' THEN
    PERFORM realtime.send(v_payload || jsonb_build_object('row', to_jsonb(r)), 'vote', 'session:' || r.session_id, true);
  ELSIF TG_TABLE_NAME = 'agenda_items' THEN
    PERFORM realtime.send(v_payload || jsonb_build_object('row', to_jsonb(r)), 'agenda_item', 'session:' || r.session_id, true);
  ELSIF TG_TABLE_NAME = 'floor_requests' THEN
    PERFORM realtime.send(v_payload || jsonb_build_object('row', to_jsonb(r)), 'floor_request', 'session:' || r.session_id, true);
  ELSIF TG_TABLE_NAME = 'attendance' THEN
    PERFORM realtime.send(v_payload, 'changed', 'session:' || r.session_id, true);
  ELSIF TG_TABLE_NAME = 'sessions' THEN
    PERFORM realtime.send(v_payload, 'changed', 'session:' || r.id, true);
    PERFORM realtime.send(v_payload, 'changed', 'organ:' || r.organ_id, true);
  ELSIF TG_TABLE_NAME = 'vote_candidates' THEN
    SELECT session_id INTO v_sid FROM votes WHERE id = r.vote_id;
    IF v_sid IS NOT NULL THEN
      PERFORM realtime.send(v_payload || jsonb_build_object('row', to_jsonb(r)), 'vote_candidate', 'session:' || v_sid, true);
    END IF;
  ELSIF TG_TABLE_NAME = 'agenda_comments' THEN
    PERFORM realtime.send(v_payload, 'changed', 'comments:' || r.agenda_item_id, true);
  ELSIF TG_TABLE_NAME = 'poll_answers' THEN
    PERFORM realtime.send(v_payload, 'changed', 'poll:' || r.poll_id, true);
  ELSIF TG_TABLE_NAME = 'session_rsvps' THEN
    PERFORM realtime.send(v_payload, 'changed', 'rsvp:' || r.session_id, true);
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'broadcast_change(%): %', TG_TABLE_NAME, SQLERRM;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION broadcast_change() FROM PUBLIC, anon, authenticated;

-- Same as 044, plus the announcer's name in the audit entry.
CREATE OR REPLACE FUNCTION announce_vote_results(p_vote_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE v RECORD; p RECORD; v_name TEXT;
BEGIN
  SELECT x.session_id, x.status, x.vote_kind, x.results_announced_at, o.org_id
    INTO v FROM votes x JOIN sessions s ON s.id = x.session_id JOIN organs o ON o.id = s.organ_id
    WHERE x.id = p_vote_id;
  IF v.session_id IS NULL THEN RAISE EXCEPTION 'vote_not_found'; END IF;
  IF NOT user_is_session_auditor(v.session_id) THEN RAISE EXCEPTION 'not_authorized'; END IF;
  IF v.status IS DISTINCT FROM 'closed' THEN RAISE EXCEPTION 'vote_not_closed'; END IF;
  IF v.results_announced_at IS NOT NULL THEN RAISE EXCEPTION 'already_announced'; END IF;

  IF v.vote_kind <> 'election' THEN
    SELECT * INTO p FROM vote_pending_results WHERE vote_id = p_vote_id;
    IF p.vote_id IS NULL THEN RAISE EXCEPTION 'no_pending_result'; END IF;
    UPDATE votes SET votes_for = p.votes_for, votes_against = p.votes_against, votes_abstain = p.votes_abstain,
      total_eligible = p.total_eligible, result = p.result
    WHERE id = p_vote_id;
    DELETE FROM vote_pending_results WHERE vote_id = p_vote_id;
  END IF;
  UPDATE votes SET results_announced_at = now(), announced_by = auth.uid() WHERE id = p_vote_id;

  SELECT coalesce(nullif(k.full_name, ''), pr.full_name) INTO v_name
  FROM profiles pr LEFT JOIN session_scrutineers k ON k.session_id = v.session_id AND k.profile_id = pr.id
  WHERE pr.id = auth.uid();
  INSERT INTO audit_log (org_id, actor_id, action, target_type, target_id, metadata)
  VALUES (v.org_id, auth.uid(), 'vote.announced', 'vote', p_vote_id,
          CASE WHEN v_name IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('by', v_name) END);
END;
$$;
REVOKE ALL ON FUNCTION announce_vote_results(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION announce_vote_results(UUID) TO authenticated;

-- Agenda of a finished sitting stays as it was.
CREATE OR REPLACE FUNCTION guard_agenda_after_sitting()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE v_status TEXT;
BEGIN
  SELECT status INTO v_status FROM sessions
  WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD.session_id ELSE NEW.session_id END;
  -- NULL: the sitting itself is being deleted (cascade) - let its items go too.
  IF v_status IS NULL OR v_status NOT IN ('closed', 'protocol_pending', 'archived') THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;
  IF TG_OP <> 'UPDATE'
     OR NEW.title IS DISTINCT FROM OLD.title
     OR NEW.item_type IS DISTINCT FROM OLD.item_type
     OR NEW.vote_type IS DISTINCT FROM OLD.vote_type
     OR NEW.vote_question IS DISTINCT FROM OLD.vote_question
     OR NEW.position IS DISTINCT FROM OLD.position
     OR NEW.session_id IS DISTINCT FROM OLD.session_id THEN
    RAISE EXCEPTION 'agenda_locked';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION guard_agenda_after_sitting() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS agenda_items_locked ON agenda_items;
CREATE TRIGGER agenda_items_locked BEFORE INSERT OR UPDATE OR DELETE ON agenda_items
  FOR EACH ROW EXECUTE FUNCTION guard_agenda_after_sitting();

-- ------------------------------------------------------------
-- Protocol notes per agenda item
-- ------------------------------------------------------------
-- agenda_items.discussion_notes existed but nothing could write it: the
-- protokolant has no UPDATE on agenda_items. Notes go through this function
-- (protocol writers only), so they survive regenerating the protocol.
CREATE OR REPLACE FUNCTION set_item_notes(p_item_id UUID, p_notes TEXT)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE v_session UUID;
BEGIN
  SELECT session_id INTO v_session FROM agenda_items WHERE id = p_item_id;
  IF v_session IS NULL THEN RAISE EXCEPTION 'item_not_found'; END IF;
  IF NOT user_can_write_protocol(v_session) THEN RAISE EXCEPTION 'not_authorized'; END IF;
  UPDATE agenda_items SET discussion_notes = nullif(btrim(left(p_notes, 20000)), '') WHERE id = p_item_id;
END;
$$;
REVOKE ALL ON FUNCTION set_item_notes(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION set_item_notes(UUID, TEXT) TO authenticated;

-- ------------------------------------------------------------
-- Draft resolution created the moment a resolution is adopted
-- ------------------------------------------------------------
-- A passed vote on a "Uchwała" / "Opinia" agenda item (or a circular vote)
-- becomes a numbered draft resolution as soon as the result is public: after
-- the committee's announcement, at once without a committee, or when the
-- chair's casting vote breaks a tie. § 1 = the draft text from the agenda item.
-- Procedural votes (formal motions) and elections never make a resolution.
CREATE OR REPLACE FUNCTION resolution_subject(p_title TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT btrim(regexp_replace(regexp_replace(regexp_replace(btrim(p_title),
    '^(Głosowanie|Opinia)\s*:\s*', '', 'i'),
    '^(projekt\s+)?(uchwał[ay]|opini[ai])(\s+nr\s+\S+)?\s+', '', 'i'),
    '^w\s+sprawie\s+', '', 'i'));
$$;

CREATE OR REPLACE FUNCTION auto_create_resolution()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v RECORD; v_num INT; v_sig TEXT; v_body TEXT; v_id UUID;
BEGIN
  IF NEW.result IS DISTINCT FROM 'passed' OR NEW.results_announced_at IS NULL
     OR NEW.floor_request_id IS NOT NULL OR NEW.vote_kind = 'election' THEN
    RETURN NULL;
  END IF;
  -- Only on the transition into "public and passed".
  IF TG_OP = 'UPDATE' AND OLD.result IS NOT DISTINCT FROM 'passed' AND OLD.results_announced_at IS NOT NULL THEN
    RETURN NULL;
  END IF;
  IF EXISTS (SELECT 1 FROM resolutions WHERE vote_id = NEW.id) THEN RETURN NULL; END IF;

  SELECT s.term_id, s.kind, a.item_type, a.title AS item_title, a.description,
         o.org_id, o.short_name, coalesce(o.resolution_prefix, 'Uchwała') AS prefix,
         coalesce(o.resolution_pattern, '{nr}/{kadencja}/{organ}') AS pattern, t.label
    INTO v
  FROM sessions s
  JOIN organs o ON o.id = s.organ_id
  JOIN terms t ON t.id = s.term_id
  LEFT JOIN agenda_items a ON a.id = NEW.agenda_item_id
  WHERE s.id = NEW.session_id;

  IF NOT (v.kind = 'circular' OR v.item_type IN ('resolution', 'opinion')) THEN RETURN NULL; END IF;

  v_num := next_resolution_number(v.term_id);
  v_sig := btrim(v.prefix || ' ' || replace(replace(replace(v.pattern,
             '{nr}', v_num::text), '{kadencja}', coalesce(v.label, '')), '{organ}', coalesce(v.short_name, '')));
  v_body := '§ 1' || E'\n\n' || coalesce(nullif(btrim(v.description), ''), '[treść uchwały do uzupełnienia]')
         || E'\n\n' || '§ 2' || E'\n\n' || 'Uchwała wchodzi w życie z dniem podjęcia.';

  INSERT INTO resolutions (vote_id, session_id, term_id, org_id, number, signature, title, body, status)
  VALUES (NEW.id, NEW.session_id, v.term_id, v.org_id, v_num, v_sig,
          resolution_subject(coalesce(v.item_title, NEW.title)), v_body, 'draft')
  RETURNING id INTO v_id;

  INSERT INTO audit_log (org_id, actor_id, action, target_type, target_id, metadata)
  VALUES (v.org_id, auth.uid(), 'resolution.created', 'resolution', v_id, jsonb_build_object('signature', v_sig, 'auto', true));
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  -- Never block announcing a result; the chair can still create it by hand.
  RAISE WARNING 'auto_create_resolution(%): %', NEW.id, SQLERRM;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION auto_create_resolution() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS votes_auto_resolution ON votes;
CREATE TRIGGER votes_auto_resolution AFTER INSERT OR UPDATE OF result, results_announced_at ON votes
  FOR EACH ROW EXECUTE FUNCTION auto_create_resolution();
