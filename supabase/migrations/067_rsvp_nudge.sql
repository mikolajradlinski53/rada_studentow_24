-- "Szturchnij spóźnialskich": a push only to councillors who haven't said whether
-- they'll come. Apart from claim_push_broadcast(), because it may be repeated
-- (every 12 hours) and is not used up when nobody could have received it.
CREATE FUNCTION claim_rsvp_nudge(p_session_id UUID)
RETURNS TABLE (sub_endpoint TEXT, sub_p256dh TEXT, sub_auth TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_term UUID; v_claimed INT;
BEGIN
  IF NOT user_can_manage_session(p_session_id) THEN RAISE EXCEPTION 'not_authorized'; END IF;
  SELECT s.term_id INTO v_term FROM sessions s JOIN terms t ON t.id = s.term_id AND t.is_active
  WHERE s.id = p_session_id AND s.kind = 'sitting' AND s.status = 'scheduled' AND s.trial_seats IS NULL AND s.scheduled_at > now();
  IF v_term IS NULL THEN RAISE EXCEPTION 'wrong_step'; END IF;

  IF NOT EXISTS (
    SELECT 1 FROM push_subscriptions ps JOIN mandates m ON m.profile_id = ps.profile_id
    WHERE m.term_id = v_term AND m.is_active AND is_voting_role(m.role) AND m.profile_id <> auth.uid()
      AND NOT EXISTS (SELECT 1 FROM session_rsvps r WHERE r.session_id = p_session_id AND r.mandate_id = m.id)
  ) THEN RETURN; END IF;

  INSERT INTO push_events AS e (event, target_id, sent_by) VALUES ('rsvp_nudge', p_session_id, auth.uid())
  ON CONFLICT (event, target_id) DO UPDATE SET sent_by = excluded.sent_by, sent_at = now()
    WHERE e.sent_at <= now() - interval '12 hours';
  GET DIAGNOSTICS v_claimed = ROW_COUNT;
  IF v_claimed = 0 THEN RAISE EXCEPTION 'nudge_too_soon'; END IF;

  RETURN QUERY
  SELECT DISTINCT ps.endpoint, ps.p256dh, ps.auth
  FROM push_subscriptions ps JOIN mandates m ON m.profile_id = ps.profile_id
  WHERE m.term_id = v_term AND m.is_active AND is_voting_role(m.role) AND m.profile_id <> auth.uid()
    AND NOT EXISTS (SELECT 1 FROM session_rsvps r WHERE r.session_id = p_session_id AND r.mandate_id = m.id);
END;
$$;
REVOKE ALL ON FUNCTION claim_rsvp_nudge(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION claim_rsvp_nudge(UUID) TO authenticated;
