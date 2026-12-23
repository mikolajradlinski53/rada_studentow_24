-- RadaStudentów24 — Migration 051: floor queue, audit log and pending materials
--
-- 1. floor_update lets people update their own request (to withdraw it), but any
--    column: one could call oneself to speak or add speaking time. The insert
--    also accepted a request that starts as 'speaking'.
-- 2. log_audit accepted any action from any member of the org, so a councillor
--    could forge "vote closed" in the log the KR relies on. Each action now needs
--    the right to do the thing it describes; other actions are not written.
-- 3. Files attached to an agenda item the KR has not approved (048) could be
--    listed and downloaded from storage by councillors. The item, its attachment
--    rows and comments were already hidden (their policies read agenda_items
--    through RLS); the storage policy checked only the org.

-- ------------------------------------------------------------
-- 1. Floor queue. Not SECURITY DEFINER: it must see the caller's role.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION guard_floor_queue()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') OR user_can_manage_session(NEW.session_id) THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'waiting' OR NEW.called_at IS NOT NULL OR NEW.ended_at IS NOT NULL OR NEW.extra_seconds <> 0 THEN
      RAISE EXCEPTION 'floor_chair_only';
    END IF;
  ELSIF NOT (OLD.status = 'waiting' AND NEW.status = 'withdrawn'
             AND to_jsonb(NEW) - 'status' = to_jsonb(OLD) - 'status') THEN
    RAISE EXCEPTION 'floor_chair_only';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS floor_requests_queue ON floor_requests;
CREATE TRIGGER floor_requests_queue BEFORE INSERT OR UPDATE ON floor_requests
  FOR EACH ROW EXECUTE FUNCTION guard_floor_queue();

-- ------------------------------------------------------------
-- 2. Audit log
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
  v_org UUID; v_session UUID; v_type TEXT; v_ok BOOLEAN := FALSE;
  v_meta JSONB := COALESCE(p_metadata, '{}'::jsonb);
BEGIN
  IF p_target_type = 'session' THEN
    v_session := p_target_id;
  ELSIF p_target_type = 'vote' THEN
    SELECT v.session_id, v.vote_type INTO v_session, v_type FROM votes v WHERE v.id = p_target_id;
  ELSIF p_target_type = 'resolution' THEN
    SELECT r.session_id INTO v_session FROM resolutions r WHERE r.id = p_target_id;
  ELSIF p_target_type = 'protocol' THEN
    SELECT p.session_id INTO v_session FROM protocols p WHERE p.id = p_target_id;
  ELSIF p_target_type = 'org' THEN
    v_org := p_target_id;
  ELSIF p_target_type = 'member' THEN
    -- The app names the org; without it the caller's first org, as before.
    v_org := COALESCE((v_meta->>'org_id')::uuid, (SELECT g FROM get_user_org_ids() AS g LIMIT 1));
    v_meta := v_meta - 'org_id';
  END IF;
  IF v_session IS NOT NULL THEN
    SELECT o.org_id INTO v_org FROM sessions s JOIN organs o ON o.id = s.organ_id WHERE s.id = v_session;
  END IF;
  IF v_org IS NULL OR NOT user_has_org_access(v_org) THEN RETURN; END IF;

  IF p_action = 'ballot.cast' AND p_target_type = 'vote' THEN
    -- Only someone who has voted, once per vote; never the choice.
    v_ok := (
      EXISTS (SELECT 1 FROM ballots b JOIN mandates m ON m.id = b.mandate_id
              WHERE b.vote_id = p_target_id AND m.profile_id = auth.uid())
      OR EXISTS (SELECT 1 FROM secret_ballot_receipts r JOIN mandates m ON m.id = r.mandate_id
                 WHERE r.vote_id = p_target_id AND m.profile_id = auth.uid())
    ) AND NOT EXISTS (SELECT 1 FROM audit_log a
                      WHERE a.action = 'ballot.cast' AND a.target_id = p_target_id AND a.actor_id = auth.uid());
    v_meta := jsonb_build_object('vote_type', v_type);
  ELSIF p_action = 'protocol.generated' THEN
    v_ok := user_can_write_protocol(v_session);
  ELSIF p_action IN ('session.opened', 'session.closed', 'session.scrutineer_added', 'session.scrutineer_removed',
                     'session.scrutineer_link', 'vote.opened', 'vote.closed', 'vote.decided',
                     'resolution.created', 'resolution.signed') THEN
    v_ok := user_can_manage_session(v_session);
  ELSIF p_action IN ('member.password_issued', 'org.organ_updated') THEN
    v_ok := user_is_org_admin(v_org);
  ELSIF p_action = 'org.created' THEN
    v_ok := is_platform_admin();
  END IF;
  IF v_ok IS NOT TRUE THEN RETURN; END IF;

  INSERT INTO audit_log (org_id, actor_id, action, target_type, target_id, metadata)
  VALUES (v_org, auth.uid(), p_action, p_target_type, p_target_id, v_meta);
END;
$$;
REVOKE ALL ON FUNCTION log_audit(TEXT, TEXT, UUID, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION log_audit(TEXT, TEXT, UUID, JSONB) TO authenticated;

-- ------------------------------------------------------------
-- 3. A file follows the visibility of its item (agenda_read, 048)
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION user_can_read_agenda_item(p_item_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM agenda_items a
    JOIN sessions s ON s.id = a.session_id
    JOIN organs o ON o.id = s.organ_id
    WHERE a.id = p_item_id AND user_has_org_access(o.org_id)
      AND (a.approval_status = 'approved' OR user_can_manage_session(s.id) OR user_is_term_kr(s.term_id))
  );
$$;
REVOKE ALL ON FUNCTION user_can_read_agenda_item(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION user_can_read_agenda_item(UUID) TO authenticated;

-- Path: <org_id>/<session_id>/<item_id>/<file>.
DROP POLICY IF EXISTS "materials_read" ON storage.objects;
CREATE POLICY "materials_read" ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'materials'
    AND user_has_org_access(storage_path_uuid(objects.name, 1))
    AND user_can_read_agenda_item(storage_path_uuid(objects.name, 3))
  );
