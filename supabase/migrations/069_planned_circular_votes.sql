-- RadaStudentów24 — Migration 069: a circular vote that opens by itself
--
-- The chair prepares the vote earlier (text, files, deadline); it waits as
-- 'pending' until opens_at. A timer in the database opens and closes votes every
-- minute and asks the app to send the notifications. Also: the draft resolution
-- made from an adopted vote can be switched off for one vote.

CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net;

ALTER TABLE votes ADD COLUMN IF NOT EXISTS opens_at TIMESTAMPTZ;
ALTER TABLE votes ADD COLUMN IF NOT EXISTS makes_resolution BOOLEAN NOT NULL DEFAULT true;

-- Settings of this installation; no client reads or writes them.
CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
ALTER TABLE app_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app_settings FROM PUBLIC, anon, authenticated;

-- SECURITY DEFINER: a client may only insert votes that are already open (guard_vote_integrity).
DROP FUNCTION IF EXISTS create_circular_vote(TEXT, TEXT, TEXT, BOOLEAN, TIMESTAMPTZ);
CREATE FUNCTION create_circular_vote(
  p_slug TEXT, p_title TEXT, p_body TEXT, p_secret BOOLEAN, p_closes_at TIMESTAMPTZ,
  p_opens_at TIMESTAMPTZ DEFAULT NULL, p_makes_resolution BOOLEAN DEFAULT true)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  t RECORD; v_title TEXT := btrim(coalesce(p_title, ''));
  v_session UUID := gen_random_uuid(); v_item UUID := gen_random_uuid(); v_vote UUID := gen_random_uuid();
  v_type TEXT := CASE WHEN p_secret THEN 'secret' ELSE 'open' END;
  v_planned BOOLEAN := coalesce(p_opens_at > now(), false);
  v_start TIMESTAMPTZ := CASE WHEN p_opens_at > now() THEN p_opens_at ELSE now() END;
BEGIN
  SELECT x.id, x.organ_id, o.org_id INTO t
  FROM terms x JOIN organs o ON o.id = x.organ_id JOIN organizations g ON g.id = o.org_id
  WHERE g.slug = p_slug AND x.is_active LIMIT 1;
  IF t.id IS NULL OR NOT coalesce(user_can_manage_term(t.id), false) THEN RAISE EXCEPTION 'not_authorized'; END IF;
  IF v_title = '' THEN RAISE EXCEPTION 'title_required'; END IF;
  IF p_closes_at IS NULL OR p_closes_at < v_start + interval '5 minutes' THEN RAISE EXCEPTION 'deadline_too_soon'; END IF;

  INSERT INTO sessions (id, organ_id, term_id, kind, title, session_type, mode, attendance_mode,
                        scheduled_at, opened_at, status, chaired_by, created_by)
  VALUES (v_session, t.organ_id, t.id, 'circular', v_title, 'extraordinary', 'remote', 'self',
          v_start, CASE WHEN v_planned THEN NULL ELSE now() END, 'in_progress', auth.uid(), auth.uid());
  INSERT INTO agenda_items (id, session_id, position, title, item_type, description, status)
  VALUES (v_item, v_session, 1, v_title, 'resolution', nullif(btrim(p_body), ''), 'in_progress');
  INSERT INTO votes (id, session_id, agenda_item_id, title, vote_type, vote_kind, status, opened_at, opens_at, closes_at, makes_resolution)
  VALUES (v_vote, v_session, v_item, 'Głosowanie: ' || v_title, v_type, 'motion',
          CASE WHEN v_planned THEN 'pending' ELSE 'open' END, CASE WHEN v_planned THEN NULL ELSE now() END,
          CASE WHEN v_planned THEN p_opens_at END, p_closes_at, coalesce(p_makes_resolution, true));
  INSERT INTO audit_log (org_id, actor_id, action, target_type, target_id, metadata)
  VALUES (t.org_id, auth.uid(), CASE WHEN v_planned THEN 'vote.planned' ELSE 'vote.opened' END, 'vote', v_vote,
          jsonb_build_object('circular', true, 'vote_type', v_type));
  RETURN jsonb_build_object('session', v_session, 'vote', v_vote);
END;
$$;
REVOKE ALL ON FUNCTION create_circular_vote(TEXT, TEXT, TEXT, BOOLEAN, TIMESTAMPTZ, TIMESTAMPTZ, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION create_circular_vote(TEXT, TEXT, TEXT, BOOLEAN, TIMESTAMPTZ, TIMESTAMPTZ, BOOLEAN) TO authenticated;

-- Calls off a vote that has not opened yet.
CREATE OR REPLACE FUNCTION cancel_planned_vote(p_vote_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE v RECORD;
BEGIN
  SELECT x.session_id, x.status, x.opens_at INTO v FROM votes x WHERE x.id = p_vote_id FOR UPDATE;
  IF v.session_id IS NULL OR NOT coalesce(user_can_manage_session(v.session_id), false) THEN RAISE EXCEPTION 'not_authorized'; END IF;
  IF v.status <> 'pending' OR v.opens_at IS NULL THEN RAISE EXCEPTION 'vote_not_planned'; END IF;
  UPDATE votes SET status = 'cancelled' WHERE id = p_vote_id;
  UPDATE sessions SET status = 'cancelled' WHERE id = v.session_id;
  INSERT INTO audit_log (org_id, actor_id, action, target_type, target_id, metadata)
  SELECT o.org_id, auth.uid(), 'vote.cancelled', 'vote', p_vote_id, jsonb_build_object('circular', true)
  FROM sessions s JOIN organs o ON o.id = s.organ_id WHERE s.id = v.session_id;
END;
$$;
REVOKE ALL ON FUNCTION cancel_planned_vote(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION cancel_planned_vote(UUID) TO authenticated;

-- Opens the votes whose time has come, then closes those past their deadline.
-- Safe for anyone signed in: it only does what is already due.
CREATE OR REPLACE FUNCTION close_due_circular_votes()
RETURNS INT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE r RECORD; n INT := 0;
BEGIN
  FOR r IN
    SELECT v.id, v.session_id, v.vote_type, o.org_id
    FROM votes v JOIN sessions s ON s.id = v.session_id JOIN organs o ON o.id = s.organ_id
    WHERE s.kind = 'circular' AND s.status = 'in_progress' AND v.status = 'pending' AND v.opens_at <= now()
    FOR UPDATE OF v SKIP LOCKED
  LOOP
    UPDATE votes SET status = 'open', opened_at = now() WHERE id = r.id;
    UPDATE sessions SET opened_at = now() WHERE id = r.session_id;
    INSERT INTO audit_log (org_id, actor_id, action, target_type, target_id, metadata)
    VALUES (r.org_id, NULL, 'vote.opened', 'vote', r.id, jsonb_build_object('circular', true, 'vote_type', r.vote_type, 'auto', true));
    n := n + 1;
  END LOOP;
  FOR r IN
    SELECT v.id FROM votes v JOIN sessions s ON s.id = v.session_id
    WHERE s.kind = 'circular' AND v.status = 'open' AND v.closes_at IS NOT NULL AND v.closes_at <= now()
    FOR UPDATE OF v SKIP LOCKED
  LOOP
    PERFORM tally_vote_core(r.id);
    n := n + 1;
  END LOOP;
  RETURN n;
END;
$$;
REVOKE ALL ON FUNCTION close_due_circular_votes() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION close_due_circular_votes() TO authenticated, service_role;

-- Planned votes that are open and whose notification has not gone out yet.
CREATE OR REPLACE FUNCTION unannounced_circular_votes()
RETURNS TABLE (vote_id UUID, session_id UUID, term_id UUID, title TEXT, closes_at TIMESTAMPTZ, slug TEXT)
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT v.id, s.id, s.term_id, s.title, v.closes_at, g.slug
  FROM votes v JOIN sessions s ON s.id = v.session_id
  JOIN organs o ON o.id = s.organ_id JOIN organizations g ON g.id = o.org_id
  WHERE s.kind = 'circular' AND v.status = 'open' AND v.opens_at IS NOT NULL AND v.closes_at > now()
    AND NOT EXISTS (SELECT 1 FROM push_events e WHERE e.event = 'vote_opened' AND e.target_id = v.id);
$$;
REVOKE ALL ON FUNCTION unannounced_circular_votes() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION unannounced_circular_votes() TO service_role;

-- Every minute. Asks again a minute later until the app has taken the notification.
CREATE OR REPLACE FUNCTION circular_tick()
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE v_url TEXT;
BEGIN
  PERFORM close_due_circular_votes();
  IF NOT EXISTS (SELECT 1 FROM unannounced_circular_votes()) THEN RETURN; END IF;
  SELECT value INTO v_url FROM app_settings WHERE key = 'app_url';
  IF v_url IS NOT NULL THEN
    PERFORM net.http_post(url := v_url || '/api/cron/circular', body := '{}'::jsonb, timeout_milliseconds := 30000);
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION circular_tick() FROM PUBLIC, anon, authenticated;

SELECT cron.schedule('circular-votes', '* * * * *', 'SELECT public.circular_tick()');
SELECT cron.schedule('forget-timer-log', '17 3 * * *', $c$DELETE FROM cron.job_run_details WHERE end_time < now() - interval '3 days'$c$);

CREATE OR REPLACE FUNCTION auto_create_resolution()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Only on the transition into "public and passed", unless switched off for this vote.
  IF NEW.result = 'passed' AND NEW.results_announced_at IS NOT NULL AND NEW.makes_resolution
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
REVOKE ALL ON FUNCTION auto_create_resolution() FROM PUBLIC, anon, authenticated;
