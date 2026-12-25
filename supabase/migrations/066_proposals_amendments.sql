-- RadaStudentów24 - Migration 066: the way of a resolution
--   1. proposals: anyone in the council writes a draft, collects support and sends it
--      to the presidium, which puts it on an agenda or declines with a reason.
--   2. amendments: a change of one passage of the draft on the agenda. Amendments are
--      settled before the draft itself; an adopted one changes the text by itself.
--   3. term_summary(): numbers for the picture of the term, no names.

-- Whose mandate the caller acts with, in the running term.
CREATE FUNCTION my_mandate(p_term_id UUID)
RETURNS UUID LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT m.id FROM mandates m JOIN terms t ON t.id = m.term_id
  WHERE m.term_id = p_term_id AND t.is_active AND m.profile_id = auth.uid() AND m.is_active AND mfa_ok();
$$;

-- 1. Proposals -----------------------------------------------------------------
CREATE TABLE proposals (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  term_id        UUID NOT NULL REFERENCES terms(id) ON DELETE CASCADE,
  mandate_id     UUID NOT NULL REFERENCES mandates(id) ON DELETE CASCADE,
  title          TEXT NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 300),
  body           TEXT NOT NULL CHECK (char_length(btrim(body)) BETWEEN 1 AND 20000),
  reason         TEXT CHECK (char_length(reason) <= 5000),
  status         TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'open', 'submitted', 'on_agenda', 'declined', 'withdrawn')),
  answer         TEXT CHECK (char_length(answer) <= 2000),
  agenda_item_id UUID REFERENCES agenda_items(id) ON DELETE SET NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX proposals_term_idx ON proposals (term_id, status);
CREATE INDEX proposals_mandate_idx ON proposals (mandate_id);
CREATE INDEX proposals_item_idx ON proposals (agenda_item_id);

CREATE TABLE proposal_supports (
  proposal_id UUID NOT NULL REFERENCES proposals(id) ON DELETE CASCADE,
  mandate_id  UUID NOT NULL REFERENCES mandates(id) ON DELETE CASCADE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (proposal_id, mandate_id)
);
CREATE INDEX proposal_supports_mandate_idx ON proposal_supports (mandate_id);

-- Read through these rules, written only by the functions below.
ALTER TABLE proposals ENABLE ROW LEVEL SECURITY;
ALTER TABLE proposal_supports ENABLE ROW LEVEL SECURITY;
CREATE POLICY proposal_read ON proposals FOR SELECT TO authenticated USING (
  (status <> 'draft' AND user_in_term(term_id)) OR mandate_id = my_mandate(term_id));
CREATE POLICY proposal_support_read ON proposal_supports FOR SELECT TO authenticated USING (
  EXISTS (SELECT 1 FROM proposals p WHERE p.id = proposal_id));
REVOKE ALL ON proposals, proposal_supports FROM anon, authenticated;
GRANT SELECT ON proposals, proposal_supports TO authenticated;

-- New (p_id null) or corrected by its author. People support a text: another text starts from zero.
CREATE FUNCTION save_proposal(p_slug TEXT, p_id UUID, p_title TEXT, p_body TEXT, p_reason TEXT)
RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v proposals%ROWTYPE; v_term UUID; v_me UUID; v_id UUID; v_title TEXT := btrim(coalesce(p_title, '')); v_body TEXT := btrim(coalesce(p_body, ''));
BEGIN
  IF v_title = '' OR v_body = '' THEN RAISE EXCEPTION 'text_required'; END IF;
  IF p_id IS NULL THEN
    SELECT t.id INTO v_term FROM terms t JOIN organs o ON o.id = t.organ_id JOIN organizations g ON g.id = o.org_id WHERE g.slug = p_slug AND t.is_active;
    v_me := my_mandate(v_term);
    IF v_me IS NULL THEN RAISE EXCEPTION 'not_authorized'; END IF;
    IF (SELECT count(*) FROM proposals WHERE mandate_id = v_me AND status IN ('draft', 'open', 'submitted')) >= 30 THEN RAISE EXCEPTION 'too_many'; END IF;
    INSERT INTO proposals (term_id, mandate_id, title, body, reason) VALUES (v_term, v_me, v_title, v_body, nullif(btrim(p_reason), '')) RETURNING id INTO v_id;
    RETURN v_id;
  END IF;
  SELECT * INTO v FROM proposals WHERE id = p_id FOR UPDATE;
  IF v.id IS NULL OR v.mandate_id IS DISTINCT FROM my_mandate(v.term_id) THEN RAISE EXCEPTION 'not_authorized'; END IF;
  IF v.status NOT IN ('draft', 'open') THEN RAISE EXCEPTION 'wrong_step'; END IF;
  UPDATE proposals SET title = v_title, body = v_body, reason = nullif(btrim(p_reason), ''), updated_at = now() WHERE id = p_id;
  IF (v_title, v_body) IS DISTINCT FROM (v.title, v.body) THEN DELETE FROM proposal_supports WHERE proposal_id = p_id; END IF;
  RETURN p_id;
END;
$$;

-- The author shows it, sends it or takes it back; the presidium declines, with a reason.
CREATE FUNCTION move_proposal(p_id UUID, p_status TEXT, p_answer TEXT DEFAULT NULL)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v proposals%ROWTYPE; v_mine BOOLEAN; v_org UUID;
BEGIN
  SELECT * INTO v FROM proposals WHERE id = p_id FOR UPDATE;
  v_mine := v.id IS NOT NULL AND v.mandate_id IS NOT DISTINCT FROM my_mandate(v.term_id);
  IF p_status = 'declined' THEN
    IF v.id IS NULL OR NOT user_can_manage_term(v.term_id) THEN RAISE EXCEPTION 'not_authorized'; END IF;
    IF v.status <> 'submitted' THEN RAISE EXCEPTION 'wrong_step'; END IF;
    IF coalesce(btrim(p_answer), '') = '' THEN RAISE EXCEPTION 'answer_required'; END IF;
  ELSE
    IF NOT v_mine THEN RAISE EXCEPTION 'not_authorized'; END IF;
    IF (v.status || '>' || coalesce(p_status, '')) NOT IN ('draft>open', 'draft>submitted', 'open>submitted', 'draft>withdrawn', 'open>withdrawn', 'submitted>withdrawn') THEN
      RAISE EXCEPTION 'wrong_step';
    END IF;
  END IF;
  UPDATE proposals SET status = p_status, answer = CASE WHEN p_status = 'declined' THEN btrim(p_answer) END, updated_at = now() WHERE id = p_id;
  IF p_status IN ('submitted', 'declined') THEN
    SELECT o.org_id INTO v_org FROM terms t JOIN organs o ON o.id = t.organ_id WHERE t.id = v.term_id;
    INSERT INTO audit_log (org_id, actor_id, action, target_type, target_id, metadata)
    VALUES (v_org, auth.uid(), 'proposal.' || p_status, 'proposal', p_id, jsonb_build_object('item', v.title));
  END IF;
END;
$$;

CREATE FUNCTION support_proposal(p_id UUID, p_on BOOLEAN)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v proposals%ROWTYPE; v_me UUID;
BEGIN
  SELECT * INTO v FROM proposals WHERE id = p_id FOR SHARE; -- not while the author is changing the text
  v_me := my_mandate(v.term_id);
  IF v_me IS NULL OR v.status = 'draft' OR NOT EXISTS (SELECT 1 FROM mandates m WHERE m.id = v_me AND is_voting_role(m.role)) THEN RAISE EXCEPTION 'not_authorized'; END IF;
  IF v.mandate_id = v_me THEN RAISE EXCEPTION 'own_proposal'; END IF;
  IF v.status NOT IN ('open', 'submitted') THEN RAISE EXCEPTION 'wrong_step'; END IF;
  IF p_on THEN INSERT INTO proposal_supports (proposal_id, mandate_id) VALUES (p_id, v_me) ON CONFLICT DO NOTHING;
  ELSE DELETE FROM proposal_supports WHERE proposal_id = p_id AND mandate_id = v_me; END IF;
END;
$$;

-- One step: the item and the link. Again only when that item or its sitting is gone.
CREATE FUNCTION proposal_to_agenda(p_id UUID, p_session_id UUID)
RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v proposals%ROWTYPE; v_item UUID; v_org UUID;
BEGIN
  SELECT * INTO v FROM proposals WHERE id = p_id FOR UPDATE;
  IF v.id IS NULL OR NOT user_can_manage_term(v.term_id) OR NOT user_can_manage_session(p_session_id) THEN RAISE EXCEPTION 'not_authorized'; END IF;
  IF NOT (v.status = 'submitted' OR (v.status = 'on_agenda' AND NOT EXISTS (
       SELECT 1 FROM agenda_items a JOIN sessions s ON s.id = a.session_id WHERE a.id = v.agenda_item_id AND s.status <> 'cancelled'))) THEN
    RAISE EXCEPTION 'wrong_step';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM sessions s WHERE s.id = p_session_id AND s.term_id = v.term_id AND s.kind = 'sitting'
                 AND s.trial_seats IS NULL AND s.status IN ('draft', 'scheduled')) THEN RAISE EXCEPTION 'bad_sitting'; END IF;
  INSERT INTO agenda_items (session_id, position, title, item_type, description)
  VALUES (p_session_id, coalesce((SELECT max(position) FROM agenda_items WHERE session_id = p_session_id), 0) + 1, v.title, 'resolution', v.body)
  RETURNING id INTO v_item;
  UPDATE proposals SET status = 'on_agenda', agenda_item_id = v_item, updated_at = now() WHERE id = p_id;
  SELECT o.org_id INTO v_org FROM terms t JOIN organs o ON o.id = t.organ_id WHERE t.id = v.term_id;
  INSERT INTO audit_log (org_id, actor_id, action, target_type, target_id, metadata)
  VALUES (v_org, auth.uid(), 'proposal.on_agenda', 'proposal', p_id, jsonb_build_object('item', v.title));
  RETURN v_item;
END;
$$;

-- 2. Amendments ------------------------------------------------------------------
CREATE TABLE amendments (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  agenda_item_id UUID NOT NULL REFERENCES agenda_items(id) ON DELETE CASCADE,
  mandate_id     UUID NOT NULL REFERENCES mandates(id) ON DELETE CASCADE,
  no             INT NOT NULL,
  -- old_text stands in the draft exactly once; new_text may be empty (a deletion).
  old_text       TEXT NOT NULL CHECK (char_length(old_text) BETWEEN 1 AND 20000),
  new_text       TEXT NOT NULL CHECK (char_length(new_text) <= 20000),
  reason         TEXT CHECK (char_length(reason) <= 1000),
  status         TEXT NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'accepted', 'rejected', 'withdrawn', 'skipped')),
  -- accepted, but the draft had changed meanwhile: the chair corrects it by hand
  applied        BOOLEAN,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (agenda_item_id, no)
);
CREATE INDEX amendments_mandate_idx ON amendments (mandate_id);
ALTER TABLE votes ADD COLUMN amendment_id UUID REFERENCES amendments(id) ON DELETE SET NULL;
CREATE INDEX votes_amendment_idx ON votes (amendment_id) WHERE amendment_id IS NOT NULL;

ALTER TABLE amendments ENABLE ROW LEVEL SECURITY;
CREATE POLICY amendment_read ON amendments FOR SELECT TO authenticated USING (user_can_read_agenda_item(agenda_item_id));
REVOKE ALL ON amendments FROM anon, authenticated;
GRANT SELECT ON amendments TO authenticated;

-- 0, 1, or 2 for "more than once"; overlapping places count too ("a a" in "a a a").
CREATE FUNCTION text_occurs(p_text TEXT, p_part TEXT) RETURNS INT LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT CASE WHEN coalesce(p_part, '') = '' OR strpos(coalesce(p_text, ''), p_part) = 0 THEN 0
    WHEN strpos(substr(p_text, strpos(p_text, p_part) + 1), p_part) = 0 THEN 1 ELSE 2 END;
$$;

CREATE FUNCTION propose_amendment(p_item_id UUID, p_old TEXT, p_new TEXT, p_reason TEXT)
RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE a RECORD; v_me UUID; v_id UUID;
BEGIN
  SELECT i.*, s.status AS sitting, s.kind, s.term_id INTO a FROM agenda_items i JOIN sessions s ON s.id = i.session_id WHERE i.id = p_item_id FOR UPDATE OF i;
  v_me := my_mandate(a.term_id);
  IF v_me IS NULL OR NOT user_can_read_agenda_item(p_item_id) THEN RAISE EXCEPTION 'not_authorized'; END IF;
  IF a.kind <> 'sitting' OR a.sitting NOT IN ('draft', 'scheduled', 'in_progress') OR a.item_type NOT IN ('resolution', 'opinion')
     OR a.approval_status <> 'approved' OR a.status = 'completed'
     OR EXISTS (SELECT 1 FROM votes v WHERE v.agenda_item_id = p_item_id AND v.amendment_id IS NULL AND v.floor_request_id IS NULL) THEN
    RAISE EXCEPTION 'too_late';
  END IF;
  IF p_new IS NULL OR p_old = p_new THEN RAISE EXCEPTION 'nothing_changed'; END IF;
  IF text_occurs(a.description, p_old) <> 1 THEN RAISE EXCEPTION 'text_changed'; END IF;
  IF (SELECT count(*) FROM amendments x WHERE x.agenda_item_id = p_item_id AND x.mandate_id = v_me AND x.status = 'proposed') >= 20 THEN RAISE EXCEPTION 'too_many'; END IF;
  INSERT INTO amendments (agenda_item_id, mandate_id, no, old_text, new_text, reason)
  VALUES (p_item_id, v_me, coalesce((SELECT max(x.no) FROM amendments x WHERE x.agenda_item_id = p_item_id), 0) + 1, p_old, p_new, nullif(btrim(p_reason), ''))
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;

-- Its author takes it back, or the chair passes over it. Not once people are voting on it.
CREATE FUNCTION drop_amendment(p_id UUID)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE a RECORD; v_mine BOOLEAN; v_org UUID;
BEGIN
  SELECT x.*, i.session_id, i.title, s.term_id INTO a FROM amendments x JOIN agenda_items i ON i.id = x.agenda_item_id JOIN sessions s ON s.id = i.session_id
  WHERE x.id = p_id FOR UPDATE OF x;
  v_mine := a.id IS NOT NULL AND a.mandate_id IS NOT DISTINCT FROM my_mandate(a.term_id);
  IF NOT v_mine AND NOT user_can_manage_session(a.session_id) THEN RAISE EXCEPTION 'not_authorized'; END IF;
  IF a.status <> 'proposed' OR EXISTS (SELECT 1 FROM votes v WHERE v.amendment_id = p_id AND v.result IS DISTINCT FROM 'no_quorum') THEN RAISE EXCEPTION 'wrong_step'; END IF;
  UPDATE amendments SET status = CASE WHEN v_mine THEN 'withdrawn' ELSE 'skipped' END WHERE id = p_id;
  IF NOT v_mine THEN
    SELECT o.org_id INTO v_org FROM sessions s JOIN organs o ON o.id = s.organ_id WHERE s.id = a.session_id;
    INSERT INTO audit_log (org_id, actor_id, action, target_type, target_id, metadata)
    VALUES (v_org, auth.uid(), 'amendment.skipped', 'session', a.session_id, jsonb_build_object('item', a.title, 'note', 'nr ' || a.no));
  END IF;
END;
$$;

-- Opened with the caller's rights: every rule for votes applies.
CREATE FUNCTION open_amendment_vote(p_id UUID, p_type TEXT)
RETURNS UUID LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE v_vote UUID := gen_random_uuid();
BEGIN
  INSERT INTO votes (id, session_id, agenda_item_id, amendment_id, title, vote_type, vote_kind, status, opened_at)
  SELECT v_vote, i.session_id, i.id, a.id, i.title, coalesce(i.vote_type, p_type), 'motion', 'open', now()
  FROM amendments a JOIN agenda_items i ON i.id = a.agenda_item_id WHERE a.id = p_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_authorized'; END IF;
  PERFORM log_audit('vote.opened', 'vote', v_vote, jsonb_build_object('item', 'poprawka'));
  RETURN v_vote;
END;
$$;

-- Amendments first, the draft after them. What people vote on is written here, not by the caller.
CREATE FUNCTION guard_vote_amendment() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE a RECORD; v_q TEXT;
BEGIN
  IF NEW.agenda_item_id IS NOT NULL THEN
    PERFORM 1 FROM agenda_items WHERE id = NEW.agenda_item_id FOR UPDATE; -- waits for an amendment being sent right now
  END IF;
  IF NEW.amendment_id IS NULL THEN
    IF NEW.agenda_item_id IS NOT NULL AND NEW.floor_request_id IS NULL AND NEW.vote_kind <> 'election'
       AND EXISTS (SELECT 1 FROM amendments x WHERE x.agenda_item_id = NEW.agenda_item_id AND x.status = 'proposed') THEN
      RAISE EXCEPTION 'amendments_first';
    END IF;
    RETURN NEW;
  END IF;
  SELECT x.*, i.title, i.description, i.session_id INTO a FROM amendments x JOIN agenda_items i ON i.id = x.agenda_item_id WHERE x.id = NEW.amendment_id FOR UPDATE OF x;
  IF a.id IS NULL OR a.agenda_item_id IS DISTINCT FROM NEW.agenda_item_id OR a.session_id IS DISTINCT FROM NEW.session_id
     OR NEW.vote_kind <> 'motion' OR NEW.floor_request_id IS NOT NULL OR a.status <> 'proposed'
     OR EXISTS (SELECT 1 FROM votes v WHERE v.amendment_id = a.id AND v.result IS DISTINCT FROM 'no_quorum') THEN
    RAISE EXCEPTION 'wrong_step';
  END IF;
  IF text_occurs(a.description, a.old_text) <> 1 THEN RAISE EXCEPTION 'text_changed'; END IF;
  v_q := CASE WHEN btrim(a.new_text) = '' THEN format('Wykreślić „%s”?', btrim(a.old_text))
              ELSE format('Zamiast „%s” wpisać „%s”?', btrim(a.old_text), btrim(a.new_text)) END;
  NEW.title := format('Poprawka %s: %s', a.no, a.title);
  NEW.question := CASE WHEN char_length(v_q) <= 700 THEN v_q ELSE 'Czy przyjąć poprawkę? Pełna treść jest przy tym punkcie porządku obrad.' END;
  NEW.threshold := 'simple_majority';
  RETURN NEW;
END;
$$;
CREATE TRIGGER votes_amendment BEFORE INSERT ON votes FOR EACH ROW EXECUTE FUNCTION guard_vote_amendment();

-- Once the result is final and public. Never blocks announcing it.
CREATE FUNCTION settle_amendment() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE a RECORD; v_ok BOOLEAN;
BEGIN
  IF NEW.amendment_id IS NULL OR NEW.results_announced_at IS NULL OR NEW.result IS NULL OR NEW.result NOT IN ('passed', 'rejected') THEN RETURN NULL; END IF;
  SELECT x.*, i.description INTO a FROM amendments x JOIN agenda_items i ON i.id = x.agenda_item_id WHERE x.id = NEW.amendment_id FOR UPDATE;
  IF a.status IS DISTINCT FROM 'proposed' THEN RETURN NULL; END IF;
  IF NEW.result = 'rejected' THEN
    UPDATE amendments SET status = 'rejected' WHERE id = a.id;
    RETURN NULL;
  END IF;
  v_ok := text_occurs(a.description, a.old_text) = 1;
  IF v_ok THEN UPDATE agenda_items SET description = replace(description, a.old_text, a.new_text) WHERE id = a.agenda_item_id; END IF;
  UPDATE amendments SET status = 'accepted', applied = v_ok WHERE id = a.id;
  RETURN NULL;
END;
$$;
CREATE TRIGGER votes_settle_amendment AFTER UPDATE OF result, results_announced_at ON votes FOR EACH ROW EXECUTE FUNCTION settle_amendment();

-- An amendment is not a resolution of its own.
CREATE OR REPLACE FUNCTION create_resolution_for_vote(p_vote_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  x RECORD; v RECORD; v_num INT; v_sig TEXT; v_body TEXT; v_id UUID;
BEGIN
  SELECT * INTO x FROM votes WHERE id = p_vote_id;
  IF x.id IS NULL OR x.result IS DISTINCT FROM 'passed' OR x.results_announced_at IS NULL
     OR x.floor_request_id IS NOT NULL OR x.amendment_id IS NOT NULL OR x.vote_kind = 'election' THEN
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM resolutions WHERE vote_id = p_vote_id) THEN RETURN; END IF;

  SELECT s.term_id, s.kind, a.item_type, a.title AS item_title, a.description,
         o.org_id, o.short_name, coalesce(o.resolution_prefix, 'Uchwała') AS prefix,
         coalesce(o.resolution_pattern, '{nr}/{kadencja}/{organ}') AS pattern, t.label
    INTO v
  FROM sessions s
  JOIN organs o ON o.id = s.organ_id
  JOIN terms t ON t.id = s.term_id
  LEFT JOIN agenda_items a ON a.id = x.agenda_item_id
  WHERE s.id = x.session_id;

  IF NOT (v.kind = 'circular' OR v.item_type IN ('resolution', 'opinion')) THEN RETURN; END IF;

  UPDATE terms SET resolution_counter = resolution_counter + 1
  WHERE id = v.term_id RETURNING resolution_counter INTO v_num;
  v_sig := btrim(v.prefix || ' ' || replace(replace(replace(v.pattern,
             '{nr}', v_num::text), '{kadencja}', coalesce(v.label, '')), '{organ}', coalesce(v.short_name, '')));
  v_body := '§ 1' || E'\n\n' || coalesce(nullif(btrim(v.description), ''), '[treść uchwały do uzupełnienia]')
         || E'\n\n' || '§ 2' || E'\n\n' || 'Uchwała wchodzi w życie z dniem podjęcia.';

  INSERT INTO resolutions (vote_id, session_id, term_id, org_id, number, signature, title, body, status)
  VALUES (p_vote_id, x.session_id, v.term_id, v.org_id, v_num, v_sig,
          resolution_subject(coalesce(v.item_title, x.title)), v_body, 'draft')
  RETURNING id INTO v_id;

  INSERT INTO audit_log (org_id, actor_id, action, target_type, target_id, metadata)
  VALUES (v.org_id, auth.uid(), 'resolution.created', 'resolution', v_id, jsonb_build_object('signature', v_sig, 'auto', true));
END;
$$;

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
  ELSIF TG_TABLE_NAME = 'amendments' THEN
    SELECT session_id INTO v_sid FROM agenda_items WHERE id = r.agenda_item_id;
    IF v_sid IS NOT NULL THEN PERFORM realtime.send(v_payload, 'changed', 'amendments:' || v_sid, true); END IF;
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

CREATE OR REPLACE FUNCTION can_receive_topic(p_topic TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE v_kind TEXT; v_id UUID;
BEGIN
  IF p_topic !~ '^(session|organ|comments|poll|rsvp|amendments):[0-9a-f-]{36}$' THEN RETURN FALSE; END IF;
  v_kind := split_part(p_topic, ':', 1);
  v_id := split_part(p_topic, ':', 2)::uuid;
  IF v_kind = 'session' THEN
    RETURN EXISTS (SELECT 1 FROM sessions s JOIN organs o ON o.id = s.organ_id WHERE s.id = v_id AND user_has_org_access(o.org_id))
      OR user_is_session_auditor(v_id);
  ELSIF v_kind IN ('rsvp', 'amendments') THEN
    RETURN EXISTS (SELECT 1 FROM sessions s JOIN organs o ON o.id = s.organ_id WHERE s.id = v_id AND user_has_org_access(o.org_id));
  ELSIF v_kind = 'organ' THEN
    RETURN EXISTS (SELECT 1 FROM organs o WHERE o.id = v_id AND user_has_org_access(o.org_id));
  ELSIF v_kind = 'comments' THEN
    RETURN EXISTS (SELECT 1 FROM agenda_items a JOIN sessions s ON s.id = a.session_id JOIN organs o ON o.id = s.organ_id
                   WHERE a.id = v_id AND user_has_org_access(o.org_id));
  ELSIF v_kind = 'poll' THEN
    RETURN EXISTS (SELECT 1 FROM polls p WHERE p.id = v_id AND user_in_term(p.term_id));
  END IF;
  RETURN FALSE;
END;
$$;
CREATE TRIGGER amendments_broadcast AFTER INSERT OR UPDATE OR DELETE ON amendments FOR EACH ROW EXECUTE FUNCTION broadcast_change();

-- 3. The term in numbers -----------------------------------------------------------
CREATE FUNCTION term_summary(p_term_id UUID)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v_org UUID; r JSONB;
BEGIN
  SELECT o.org_id INTO v_org FROM terms t JOIN organs o ON o.id = t.organ_id WHERE t.id = p_term_id;
  IF v_org IS NULL OR NOT user_has_org_access(v_org) THEN RETURN NULL; END IF;
  WITH held AS (
    SELECT s.id, s.opened_at, s.closed_at FROM sessions s
    WHERE s.term_id = p_term_id AND s.kind = 'sitting' AND s.trial_seats IS NULL AND s.opened_at IS NOT NULL AND s.status IN ('closed', 'protocol_pending', 'archived')
  ), v AS (
    SELECT x.* FROM votes x JOIN sessions s ON s.id = x.session_id
    WHERE s.term_id = p_term_id AND s.trial_seats IS NULL AND x.status = 'closed' AND x.results_announced_at IS NOT NULL
  ), seats AS (
    SELECT m.id FROM mandates m WHERE m.term_id = p_term_id AND m.is_active AND is_voting_role(m.role)
  )
  SELECT jsonb_build_object(
    'sittings', (SELECT count(*) FROM held),
    'longest_min', (SELECT round(max(extract(epoch FROM closed_at - opened_at)) / 60)::int FROM held),
    'total_min', (SELECT round(sum(extract(epoch FROM closed_at - opened_at)) / 60)::int FROM held),
    'attendance', (SELECT CASE WHEN (SELECT count(*) FROM held) * (SELECT count(*) FROM seats) > 0 THEN
      round(100.0 * (SELECT count(*) FROM attendance a WHERE a.session_id IN (SELECT id FROM held) AND a.mandate_id IN (SELECT id FROM seats)
        AND a.status IN ('present', 'late', 'left_early')) / ((SELECT count(*) FROM held) * (SELECT count(*) FROM seats)))::int END),
    'resolutions', (SELECT count(*) FROM resolutions x WHERE x.term_id = p_term_id AND x.status <> 'revoked'),
    'votes', (SELECT count(*) FROM v),
    'unanimous', (SELECT count(*) FROM v WHERE v.vote_kind <> 'election' AND v.result = 'passed' AND v.votes_for > 1 AND v.votes_against = 0 AND v.votes_abstain = 0),
    'speeches', (SELECT count(*) FROM floor_requests f WHERE f.session_id IN (SELECT id FROM held) AND f.kind <> 'formal' AND f.called_at IS NOT NULL),
    'amendments', (SELECT count(*) FROM amendments a JOIN agenda_items i ON i.id = a.agenda_item_id WHERE i.session_id IN (SELECT id FROM held) AND a.status = 'accepted')
  ) INTO r;
  RETURN r;
END;
$$;

REVOKE ALL ON FUNCTION guard_vote_amendment(), settle_amendment() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION my_mandate(UUID), save_proposal(TEXT, UUID, TEXT, TEXT, TEXT), move_proposal(UUID, TEXT, TEXT), support_proposal(UUID, BOOLEAN),
  proposal_to_agenda(UUID, UUID), propose_amendment(UUID, TEXT, TEXT, TEXT), drop_amendment(UUID), open_amendment_vote(UUID, TEXT), term_summary(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION my_mandate(UUID), save_proposal(TEXT, UUID, TEXT, TEXT, TEXT), move_proposal(UUID, TEXT, TEXT), support_proposal(UUID, BOOLEAN),
  proposal_to_agenda(UUID, UUID), propose_amendment(UUID, TEXT, TEXT, TEXT), drop_amendment(UUID), open_amendment_vote(UUID, TEXT), term_summary(UUID) TO authenticated;
