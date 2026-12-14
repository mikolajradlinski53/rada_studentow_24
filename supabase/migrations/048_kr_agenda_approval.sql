-- RadaStudentów24 — Migration 048: Komisja Rewizyjna approves the agenda
--
-- Every agenda item added - or whose content changes (title, type, open/secret,
-- the question put to the vote, the draft resolution) - before the sitting
-- starts waits for the KR. Until a KR member approves it:
--   * councillors don't see it (RLS), nor the projector / protocol,
--   * no vote can be opened on it.
-- The KR gets a push + a list "Do akceptacji"; the chair sees the status and
-- the KR's note when an item is rejected, and gets a push with the decision.
-- Terms without an active KR, and items added during a live sitting (the
-- council itself votes on changing the agenda), are approved at once.
-- The approval columns can only change through review_agenda_item().

ALTER TABLE agenda_items
  ADD COLUMN IF NOT EXISTS approval_status TEXT NOT NULL DEFAULT 'approved'
    CHECK (approval_status IN ('pending', 'approved', 'rejected')),
  ADD COLUMN IF NOT EXISTS approval_note TEXT,
  ADD COLUMN IF NOT EXISTS reviewed_by UUID REFERENCES profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ;

-- An active Komisja Rewizyjna member of the term (role 'auditor').
CREATE OR REPLACE FUNCTION user_is_term_kr(p_term_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM mandates m
    WHERE m.term_id = p_term_id AND m.profile_id = auth.uid() AND m.is_active AND m.role = 'auditor'
  );
$$;
REVOKE ALL ON FUNCTION user_is_term_kr(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION user_is_term_kr(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION term_has_kr(p_term_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$ SELECT EXISTS (SELECT 1 FROM mandates m WHERE m.term_id = p_term_id AND m.is_active AND m.role = 'auditor'); $$;
REVOKE ALL ON FUNCTION term_has_kr(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION term_has_kr(UUID) TO authenticated;

-- A new round of review: the KR (and then the chair) get notified again.
CREATE OR REPLACE FUNCTION forget_agenda_push(p_item_id UUID)
RETURNS VOID
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  DELETE FROM push_events WHERE event IN ('agenda_review', 'agenda_reviewed') AND target_id = p_item_id
    AND EXISTS (SELECT 1 FROM agenda_items a WHERE a.id = p_item_id AND user_can_manage_session(a.session_id));
$$;
-- Called from the agenda trigger, which runs as the caller (a chair writing the agenda).
REVOKE ALL ON FUNCTION forget_agenda_push(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION forget_agenda_push(UUID) TO authenticated;

-- Sets / guards the approval state on every write. Deliberately NOT security
-- definer: current_user must be the caller's role to tell an API write
-- ('authenticated') from review_agenda_item() / the service role.
CREATE OR REPLACE FUNCTION agenda_approval()
RETURNS TRIGGER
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
  v_gate := v_status IN ('draft', 'scheduled') AND term_has_kr(v_term);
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

DROP TRIGGER IF EXISTS agenda_items_approval ON agenda_items;
CREATE TRIGGER agenda_items_approval BEFORE INSERT OR UPDATE ON agenda_items
  FOR EACH ROW EXECUTE FUNCTION agenda_approval();

-- The KR's decision.
CREATE OR REPLACE FUNCTION review_agenda_item(p_item_id UUID, p_approve BOOLEAN, p_note TEXT DEFAULT NULL)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE i RECORD;
BEGIN
  SELECT a.id, a.title, a.approval_status, a.session_id, s.term_id, o.org_id
    INTO i FROM agenda_items a JOIN sessions s ON s.id = a.session_id JOIN organs o ON o.id = s.organ_id
    WHERE a.id = p_item_id;
  IF i.id IS NULL THEN RAISE EXCEPTION 'item_not_found'; END IF;
  IF NOT (user_is_term_kr(i.term_id) OR is_platform_admin()) THEN RAISE EXCEPTION 'not_authorized'; END IF;
  IF NOT p_approve AND coalesce(btrim(p_note), '') = '' THEN RAISE EXCEPTION 'note_required'; END IF;

  PERFORM set_config('rada.agenda_review', 'on', true);
  UPDATE agenda_items SET
    approval_status = CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END,
    approval_note = nullif(btrim(left(p_note, 2000)), ''),
    reviewed_by = auth.uid(), reviewed_at = now()
  WHERE id = p_item_id;
  PERFORM set_config('rada.agenda_review', 'off', true);

  DELETE FROM push_events WHERE event = 'agenda_reviewed' AND target_id = p_item_id;
  INSERT INTO audit_log (org_id, actor_id, action, target_type, target_id, metadata)
  VALUES (i.org_id, auth.uid(), CASE WHEN p_approve THEN 'agenda.approved' ELSE 'agenda.rejected' END, 'session', i.session_id,
          jsonb_build_object('item', i.title) || CASE WHEN coalesce(btrim(p_note), '') <> '' THEN jsonb_build_object('note', btrim(p_note)) ELSE '{}'::jsonb END);
END;
$$;
REVOKE ALL ON FUNCTION review_agenda_item(UUID, BOOLEAN, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION review_agenda_item(UUID, BOOLEAN, TEXT) TO authenticated;

-- Councillors see approved items only; the chair/admin and the KR see all.
DROP POLICY IF EXISTS "agenda_read" ON agenda_items;
CREATE POLICY "agenda_read" ON agenda_items FOR SELECT
  USING (EXISTS (
    SELECT 1 FROM sessions s JOIN organs o ON o.id = s.organ_id
    WHERE s.id = agenda_items.session_id AND user_has_org_access(o.org_id)
      AND (agenda_items.approval_status = 'approved'
           OR user_can_manage_session(s.id)
           OR user_is_term_kr(s.term_id))
  ));

-- No vote on an item the KR hasn't approved.
CREATE OR REPLACE FUNCTION guard_vote_item_approved()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.agenda_item_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM agenda_items a WHERE a.id = NEW.agenda_item_id AND a.approval_status <> 'approved'
  ) THEN
    RAISE EXCEPTION 'agenda_item_not_approved';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION guard_vote_item_approved() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS votes_item_approved ON votes;
CREATE TRIGGER votes_item_approved BEFORE INSERT ON votes
  FOR EACH ROW EXECUTE FUNCTION guard_vote_item_approved();

-- Push: 'agenda_review' (to the KR) and 'agenda_reviewed' (to the chair/admins).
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
        END;
END;
$$;
REVOKE ALL ON FUNCTION claim_push_broadcast(TEXT, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION claim_push_broadcast(TEXT, UUID) TO authenticated;

-- Realtime: same as 045, without the content of items the KR hasn't approved.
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
    -- Items the KR hasn't approved are hidden from councillors (048): no content
    -- on the shared topic, only a signal; the chair / KR refetch through RLS.
    IF r.approval_status = 'approved' AND (TG_OP <> 'UPDATE' OR OLD.approval_status = 'approved') THEN
      PERFORM realtime.send(v_payload || jsonb_build_object('row', to_jsonb(r)), 'agenda_item', 'session:' || r.session_id, true);
    ELSE
      PERFORM realtime.send(v_payload, 'changed', 'session:' || r.session_id, true);
    END IF;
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
