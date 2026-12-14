-- RadaStudentów24 — Migration 044: Komisja Skrutacyjna per sitting
--
-- Until now only the Komisja Rewizyjna (role 'auditor') could see and announce
-- the results of a vote (migration 039). The scrutiny committee is in fact
-- appointed at every sitting and need not be the KR, nor even hold a mandate.
--
--   * session_scrutineers: the committee of one sitting, entered by email.
--     A row links to the account (profile_id) as soon as one exists for that
--     email (on insert and on signup).
--   * user_is_session_auditor(): an appointed committee takes over; a sitting
--     without one falls back to the KR as before. Committee rights last only
--     while the sitting is not over (draft / scheduled / in_progress).
--   * tally_vote(): holds results when the sitting has a committee OR a KR.
--   * scrutiny_state(): everything a committee member needs in one call, so a
--     guest without a mandate does not need read access to the whole org.
--   * can_receive_topic(): the committee receives the sitting's live topic.
--   * announce_vote_results() writes the audit entry itself.
--
-- Fixes found in the audit:
--   * log_audit() let any signed-in user write entries into ANY org's log
--     (forging the log the KR relies on). Now only for an org one has access to.
--   * a sitting could be closed while results still waited for announcement;
--     those votes then stayed without a result forever.

-- ------------------------------------------------------------
-- Committee of a sitting
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS session_scrutineers (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id  UUID NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  email       TEXT NOT NULL CHECK (email = lower(btrim(email)) AND email LIKE '%_@_%'),
  full_name   TEXT,
  profile_id  UUID REFERENCES profiles(id) ON DELETE SET NULL,
  added_by    UUID REFERENCES profiles(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (session_id, email)
);
CREATE INDEX IF NOT EXISTS session_scrutineers_profile_idx ON session_scrutineers (profile_id);
ALTER TABLE session_scrutineers ENABLE ROW LEVEL SECURITY;

-- Link to an existing account by email.
CREATE OR REPLACE FUNCTION link_scrutineer_profile()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  NEW.email := lower(btrim(NEW.email));
  IF NEW.profile_id IS NULL THEN
    SELECT p.id INTO NEW.profile_id FROM profiles p WHERE lower(p.email) = NEW.email LIMIT 1;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION link_scrutineer_profile() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS session_scrutineers_link ON session_scrutineers;
CREATE TRIGGER session_scrutineers_link BEFORE INSERT OR UPDATE OF email ON session_scrutineers
  FOR EACH ROW EXECUTE FUNCTION link_scrutineer_profile();

-- ... and when the account is created later (first login with the link).
CREATE OR REPLACE FUNCTION link_profile_scrutineers()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE session_scrutineers SET profile_id = NEW.id
  WHERE profile_id IS NULL AND email = lower(NEW.email);
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION link_profile_scrutineers() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS profiles_link_scrutineers ON profiles;
CREATE TRIGGER profiles_link_scrutineers AFTER INSERT ON profiles
  FOR EACH ROW EXECUTE FUNCTION link_profile_scrutineers();

CREATE OR REPLACE FUNCTION session_has_scrutineers(p_session_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$ SELECT EXISTS (SELECT 1 FROM session_scrutineers WHERE session_id = p_session_id); $$;
REVOKE ALL ON FUNCTION session_has_scrutineers(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION session_has_scrutineers(UUID) TO authenticated;

-- Who announces the results of this sitting: the appointed committee while the
-- sitting lasts; without a committee the active KR of the term (as in 039).
CREATE OR REPLACE FUNCTION user_is_session_auditor(p_session_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT is_platform_admin() OR CASE
    WHEN session_has_scrutineers(p_session_id) THEN EXISTS (
      SELECT 1 FROM session_scrutineers k JOIN sessions s ON s.id = k.session_id
      WHERE k.session_id = p_session_id AND k.profile_id = auth.uid()
        AND s.status IN ('draft', 'scheduled', 'in_progress')
    )
    ELSE EXISTS (
      SELECT 1 FROM sessions s JOIN mandates m ON m.term_id = s.term_id
      WHERE s.id = p_session_id AND m.profile_id = auth.uid() AND m.is_active AND m.role = 'auditor'
    )
  END;
$$;
REVOKE ALL ON FUNCTION user_is_session_auditor(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION user_is_session_auditor(UUID) TO authenticated;

-- Members of the org see the committee; the chair manages it; a member sees own rows.
DROP POLICY IF EXISTS "scrutineer_read" ON session_scrutineers;
CREATE POLICY "scrutineer_read" ON session_scrutineers FOR SELECT
  USING (
    profile_id = auth.uid()
    OR EXISTS (SELECT 1 FROM sessions s JOIN organs o ON o.id = s.organ_id
               WHERE s.id = session_scrutineers.session_id AND user_has_org_access(o.org_id))
  );
DROP POLICY IF EXISTS "scrutineer_insert" ON session_scrutineers;
CREATE POLICY "scrutineer_insert" ON session_scrutineers FOR INSERT
  WITH CHECK (user_can_manage_session(session_id));
DROP POLICY IF EXISTS "scrutineer_update" ON session_scrutineers;
CREATE POLICY "scrutineer_update" ON session_scrutineers FOR UPDATE
  USING (user_can_manage_session(session_id)) WITH CHECK (user_can_manage_session(session_id));
DROP POLICY IF EXISTS "scrutineer_delete" ON session_scrutineers;
CREATE POLICY "scrutineer_delete" ON session_scrutineers FOR DELETE
  USING (user_can_manage_session(session_id));

-- Sittings where I am on the committee right now (landing page for a guest).
CREATE OR REPLACE FUNCTION my_scrutiny_sessions()
RETURNS TABLE (session_id UUID, title TEXT, status TEXT, scheduled_at TIMESTAMPTZ, org_slug TEXT, org_name TEXT)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT s.id, s.title, s.status, s.scheduled_at, g.slug, g.name
  FROM session_scrutineers k
  JOIN sessions s ON s.id = k.session_id
  JOIN organs o ON o.id = s.organ_id
  JOIN organizations g ON g.id = o.org_id
  WHERE k.profile_id = auth.uid() AND s.status IN ('draft', 'scheduled', 'in_progress')
  ORDER BY (s.status = 'in_progress') DESC, s.scheduled_at;
$$;
REVOKE ALL ON FUNCTION my_scrutiny_sessions() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION my_scrutiny_sessions() TO authenticated;

-- ------------------------------------------------------------
-- Ending a vote: hold the result when the sitting has a committee or a KR
-- (same as 039 otherwise).
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION tally_vote(p_vote_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE v RECORD; v_hold BOOLEAN; t RECORD;
BEGIN
  SELECT x.session_id, x.status, x.vote_kind, x.floor_request_id, s.kind AS session_kind, s.term_id
    INTO v FROM votes x JOIN sessions s ON s.id = x.session_id WHERE x.id = p_vote_id;
  IF v.session_id IS NULL THEN RAISE EXCEPTION 'vote_not_found'; END IF;
  IF NOT user_can_manage_session(v.session_id) THEN RAISE EXCEPTION 'not_authorized'; END IF;
  IF v.status IS DISTINCT FROM 'open' THEN RAISE EXCEPTION 'vote_not_open'; END IF;

  v_hold := session_has_scrutineers(v.session_id)
    OR EXISTS (SELECT 1 FROM mandates m WHERE m.term_id = v.term_id AND m.is_active AND m.role = 'auditor');

  IF v.session_kind = 'circular' OR v.floor_request_id IS NOT NULL OR NOT v_hold THEN
    IF v.vote_kind = 'election' THEN
      UPDATE votes SET status = 'closed', closed_at = now(), results_announced_at = now() WHERE id = p_vote_id;
    ELSE
      PERFORM tally_vote_core(p_vote_id);
    END IF;
    RETURN;
  END IF;

  IF v.vote_kind <> 'election' THEN
    SELECT * INTO t FROM compute_vote_tally(p_vote_id);
    INSERT INTO vote_pending_results (vote_id, votes_for, votes_against, votes_abstain, total_eligible, result)
    VALUES (p_vote_id, t.o_for, t.o_against, t.o_abstain, t.o_present, t.o_result)
    ON CONFLICT (vote_id) DO UPDATE SET votes_for = EXCLUDED.votes_for, votes_against = EXCLUDED.votes_against,
      votes_abstain = EXCLUDED.votes_abstain, total_eligible = EXCLUDED.total_eligible, result = EXCLUDED.result, computed_at = now();
  END IF;
  UPDATE votes SET status = 'closed', closed_at = now() WHERE id = p_vote_id;
END;
$$;
REVOKE ALL ON FUNCTION tally_vote(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION tally_vote(UUID) TO authenticated;

-- Announce + audit entry in one step (a guest member has no org access for log_audit).
CREATE OR REPLACE FUNCTION announce_vote_results(p_vote_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE v RECORD; p RECORD; v_org UUID;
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

  INSERT INTO audit_log (org_id, actor_id, action, target_type, target_id, metadata)
  VALUES (v.org_id, auth.uid(), 'vote.announced', 'vote', p_vote_id, '{}'::jsonb);
END;
$$;
REVOKE ALL ON FUNCTION announce_vote_results(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION announce_vote_results(UUID) TO authenticated;

-- ------------------------------------------------------------
-- The committee panel in one call (no org-wide read access needed)
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION scrutiny_state(p_session_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT user_is_session_auditor(p_session_id) THEN RAISE EXCEPTION 'not_authorized'; END IF;

  RETURN (
    SELECT jsonb_build_object(
      'session', jsonb_build_object('id', s.id, 'title', s.title, 'status', s.status,
        'scheduled_at', s.scheduled_at, 'org_name', g.name, 'org_slug', g.slug),
      'quorum', calculate_quorum(s.id),
      'current_item', (SELECT a.title FROM agenda_items a WHERE a.session_id = s.id AND a.status = 'in_progress' LIMIT 1),
      'committee', coalesce((SELECT jsonb_agg(coalesce(nullif(k.full_name, ''), p.full_name, k.email) ORDER BY k.created_at)
        FROM session_scrutineers k LEFT JOIN profiles p ON p.id = k.profile_id WHERE k.session_id = s.id), '[]'::jsonb),
      'open_vote', (SELECT jsonb_build_object('id', v.id, 'title', v.title, 'question', v.question,
          'vote_kind', v.vote_kind, 'vote_type', v.vote_type, 'cast', v.secret_cast_count)
        FROM votes v WHERE v.session_id = s.id AND v.status = 'open' ORDER BY v.opened_at DESC LIMIT 1),
      -- Ended, waiting for the announcement: the result only this committee sees.
      'pending', coalesce((SELECT jsonb_agg(jsonb_build_object(
          'id', v.id, 'title', v.title, 'question', v.question, 'vote_kind', v.vote_kind,
          'vote_type', v.vote_type, 'cast', v.secret_cast_count, 'seats', v.seats,
          'result', (SELECT to_jsonb(r) - 'vote_id' - 'computed_at' FROM vote_pending_results r WHERE r.vote_id = v.id),
          'candidates', CASE WHEN v.vote_kind = 'election' THEN coalesce((
            SELECT jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'votes', coalesce(ct.votes, 0))
                             ORDER BY coalesce(ct.votes, 0) DESC, c.position)
            FROM vote_candidates c LEFT JOIN candidate_tallies ct ON ct.candidate_id = c.id
            WHERE c.vote_id = v.id), '[]'::jsonb) END
        ) ORDER BY v.closed_at)
        FROM votes v WHERE v.session_id = s.id AND v.status = 'closed' AND v.results_announced_at IS NULL), '[]'::jsonb),
      'announced', coalesce((SELECT jsonb_agg(jsonb_build_object(
          'id', v.id, 'title', v.title, 'vote_kind', v.vote_kind, 'result', v.result,
          'votes_for', v.votes_for, 'votes_against', v.votes_against, 'votes_abstain', v.votes_abstain,
          'cast', v.secret_cast_count, 'announced_at', v.results_announced_at
        ) ORDER BY v.results_announced_at DESC)
        FROM votes v WHERE v.session_id = s.id AND v.status = 'closed' AND v.results_announced_at IS NOT NULL), '[]'::jsonb)
    )
    FROM sessions s JOIN organs o ON o.id = s.organ_id JOIN organizations g ON g.id = o.org_id
    WHERE s.id = p_session_id
  );
END;
$$;
REVOKE ALL ON FUNCTION scrutiny_state(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION scrutiny_state(UUID) TO authenticated;

-- ------------------------------------------------------------
-- Live topic: the committee of the sitting may listen too
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION can_receive_topic(p_topic TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE v_kind TEXT; v_id UUID;
BEGIN
  IF p_topic !~ '^(session|organ|comments|poll|rsvp):[0-9a-f-]{36}$' THEN RETURN FALSE; END IF;
  v_kind := split_part(p_topic, ':', 1);
  v_id := split_part(p_topic, ':', 2)::uuid;
  IF v_kind = 'session' THEN
    RETURN EXISTS (SELECT 1 FROM sessions s JOIN organs o ON o.id = s.organ_id WHERE s.id = v_id AND user_has_org_access(o.org_id))
      OR user_is_session_auditor(v_id);
  ELSIF v_kind = 'rsvp' THEN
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
REVOKE ALL ON FUNCTION can_receive_topic(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION can_receive_topic(TEXT) TO authenticated;

-- ------------------------------------------------------------
-- Audit fix: log_audit writes only into an org the caller belongs to
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION log_audit(
  p_action      TEXT,
  p_target_type TEXT,
  p_target_id   UUID,
  p_metadata    JSONB DEFAULT '{}'
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org UUID;
BEGIN
  IF p_target_type = 'session' THEN
    SELECT o.org_id INTO v_org FROM sessions s JOIN organs o ON o.id = s.organ_id WHERE s.id = p_target_id;
  ELSIF p_target_type = 'vote' THEN
    SELECT o.org_id INTO v_org FROM votes v JOIN sessions s ON s.id = v.session_id JOIN organs o ON o.id = s.organ_id WHERE v.id = p_target_id;
  ELSIF p_target_type = 'resolution' THEN
    SELECT o.org_id INTO v_org FROM resolutions r JOIN sessions s ON s.id = r.session_id JOIN organs o ON o.id = s.organ_id WHERE r.id = p_target_id;
  ELSIF p_target_type = 'protocol' THEN
    SELECT o.org_id INTO v_org FROM protocols p JOIN sessions s ON s.id = p.session_id JOIN organs o ON o.id = s.organ_id WHERE p.id = p_target_id;
  END IF;

  IF v_org IS NULL THEN
    SELECT g INTO v_org FROM get_user_org_ids() AS g LIMIT 1;
  END IF;
  -- Nothing attributable, or an org the caller has no access to: skip.
  IF v_org IS NULL OR NOT user_has_org_access(v_org) THEN
    RETURN;
  END IF;

  INSERT INTO audit_log (org_id, actor_id, action, target_type, target_id, metadata)
  VALUES (v_org, auth.uid(), p_action, p_target_type, p_target_id, COALESCE(p_metadata, '{}'::jsonb));
END;
$$;
REVOKE ALL ON FUNCTION log_audit(TEXT, TEXT, UUID, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION log_audit(TEXT, TEXT, UUID, JSONB) TO authenticated;

-- ------------------------------------------------------------
-- A sitting cannot end while results wait for the announcement
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION guard_session_close()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF OLD.status = 'in_progress' AND NEW.status IS DISTINCT FROM 'in_progress'
     AND EXISTS (SELECT 1 FROM votes v WHERE v.session_id = NEW.id AND v.status = 'closed' AND v.results_announced_at IS NULL) THEN
    RAISE EXCEPTION 'results_not_announced';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION guard_session_close() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS sessions_guard_close ON sessions;
CREATE TRIGGER sessions_guard_close BEFORE UPDATE OF status ON sessions
  FOR EACH ROW EXECUTE FUNCTION guard_session_close();
