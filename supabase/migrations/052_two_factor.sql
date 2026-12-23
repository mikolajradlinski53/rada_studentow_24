-- RadaStudentów24 — Migration 052: two-factor sign-in (TOTP), enforced in the database
--
-- A screen in the app would not stop a stolen password: the API accepts it
-- directly. So the permission helpers give nothing to a session that still owes
-- the second factor (JWT "aal" is aal1):
--   * whoever turned 2FA on must always pass it;
--   * superadmins, org admins and the Komisja Rewizyjna must have it, once
--     mfa_enforced() is true. It starts FALSE so nobody is locked out before
--     enrolment is confirmed to work; a one-line migration turns it on.
-- mfa_status() tells the app what the session owes: ok / verify / enroll.

CREATE OR REPLACE FUNCTION mfa_enforced()
RETURNS BOOLEAN LANGUAGE sql IMMUTABLE SET search_path = public
AS $$ SELECT FALSE; $$;

-- Roles that must use 2FA.
CREATE OR REPLACE FUNCTION mfa_role()
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT EXISTS (SELECT 1 FROM platform_admins WHERE profile_id = auth.uid())
    OR EXISTS (
      SELECT 1 FROM mandates m JOIN terms t ON t.id = m.term_id
      WHERE m.profile_id = auth.uid() AND m.is_active AND t.is_active AND m.role IN ('admin', 'auditor')
    );
$$;

CREATE OR REPLACE FUNCTION mfa_status()
RETURNS TEXT LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT CASE
    WHEN auth.jwt() ->> 'aal' = 'aal2' THEN 'ok'
    WHEN EXISTS (SELECT 1 FROM auth.mfa_factors f WHERE f.user_id = auth.uid() AND f.status = 'verified') THEN 'verify'
    WHEN mfa_enforced() AND mfa_role() THEN 'enroll'
    ELSE 'ok'
  END;
$$;

CREATE OR REPLACE FUNCTION mfa_ok()
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$ SELECT mfa_status() = 'ok'; $$;

REVOKE ALL ON FUNCTION mfa_role() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION mfa_status() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION mfa_ok() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION mfa_role(), mfa_status(), mfa_ok() TO authenticated;

-- ------------------------------------------------------------
-- Permission helpers: as before, plus mfa_ok() (last, so it runs only for
-- people who would otherwise pass).
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION is_platform_admin()
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$ SELECT EXISTS (SELECT 1 FROM platform_admins WHERE profile_id = auth.uid()) AND mfa_ok(); $$;

CREATE OR REPLACE FUNCTION user_has_org_access(p_org_id UUID)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT is_platform_admin() OR (EXISTS (
    SELECT 1 FROM mandates m
    JOIN terms t ON t.id = m.term_id
    JOIN organs o ON o.id = t.organ_id
    WHERE m.profile_id = auth.uid() AND o.org_id = p_org_id
      AND m.is_active = true AND t.is_active = true
  ) AND mfa_ok());
$$;

CREATE OR REPLACE FUNCTION user_is_org_admin(p_org_id UUID)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT is_platform_admin() OR (EXISTS (
    SELECT 1 FROM mandates m
    JOIN terms t ON t.id = m.term_id
    JOIN organs o ON o.id = t.organ_id
    WHERE m.profile_id = auth.uid() AND o.org_id = p_org_id
      AND m.is_active = true AND t.is_active = true AND m.role = 'admin'
  ) AND mfa_ok());
$$;

CREATE OR REPLACE FUNCTION get_user_org_ids()
RETURNS SETOF UUID LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT DISTINCT o.org_id
  FROM mandates m
  JOIN terms t ON t.id = m.term_id
  JOIN organs o ON o.id = t.organ_id
  WHERE m.profile_id = auth.uid() AND m.is_active = true AND t.is_active = true AND mfa_ok()
  UNION
  SELECT org.id FROM organizations org WHERE is_platform_admin();
$$;

CREATE OR REPLACE FUNCTION user_in_term(p_term_id UUID)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT is_platform_admin() OR (EXISTS (
    SELECT 1 FROM mandates m WHERE m.term_id = p_term_id AND m.profile_id = auth.uid() AND m.is_active
  ) AND mfa_ok());
$$;

CREATE OR REPLACE FUNCTION user_can_manage_term(p_term_id UUID)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT is_platform_admin() OR (EXISTS (
    SELECT 1 FROM mandates m WHERE m.term_id = p_term_id AND m.profile_id = auth.uid()
      AND m.is_active AND m.role IN ('admin', 'chair')
  ) AND mfa_ok());
$$;

CREATE OR REPLACE FUNCTION user_is_term_kr(p_term_id UUID)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM mandates m
    WHERE m.term_id = p_term_id AND m.profile_id = auth.uid() AND m.is_active AND m.role = 'auditor'
  ) AND mfa_ok();
$$;

CREATE OR REPLACE FUNCTION user_can_manage_session(p_session_id UUID)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT is_platform_admin() OR ((
    EXISTS (
      SELECT 1 FROM sessions s JOIN mandates m ON m.term_id = s.term_id
      WHERE s.id = p_session_id AND m.profile_id = auth.uid() AND m.is_active = true AND m.role IN ('admin', 'chair')
    )
    OR EXISTS (SELECT 1 FROM sessions s WHERE s.id = p_session_id AND s.chaired_by = auth.uid())
  ) AND mfa_ok());
$$;

CREATE OR REPLACE FUNCTION user_can_write_protocol(p_session_id UUID)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT user_can_manage_session(p_session_id) OR ((
    EXISTS (
      SELECT 1 FROM sessions s JOIN mandates m ON m.term_id = s.term_id
      WHERE s.id = p_session_id AND m.profile_id = auth.uid() AND m.is_active = true AND m.role = 'secretary'
    )
    OR EXISTS (SELECT 1 FROM sessions s WHERE s.id = p_session_id AND s.protocol_by = auth.uid())
  ) AND mfa_ok());
$$;

CREATE OR REPLACE FUNCTION user_is_session_auditor(p_session_id UUID)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT is_platform_admin() OR (CASE
    WHEN session_has_scrutineers(p_session_id) THEN EXISTS (
      SELECT 1 FROM session_scrutineers k JOIN sessions s ON s.id = k.session_id
      WHERE k.session_id = p_session_id AND k.profile_id = auth.uid()
        AND s.status IN ('draft', 'scheduled', 'in_progress')
    )
    ELSE EXISTS (
      SELECT 1 FROM sessions s JOIN mandates m ON m.term_id = s.term_id
      WHERE s.id = p_session_id AND m.profile_id = auth.uid() AND m.is_active AND m.role = 'auditor'
    )
  END AND mfa_ok());
$$;

-- ------------------------------------------------------------
-- Rules that looked at mandates directly
-- ------------------------------------------------------------
-- Votes (cast_ballot / cast_election_ballots both end in this trigger, 050).
CREATE OR REPLACE FUNCTION guard_voting_mandate()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE v_session UUID; v_kind TEXT;
BEGIN
  IF NEW.mandate_id IS NULL THEN RETURN NEW; END IF;
  IF NOT mfa_ok() THEN RAISE EXCEPTION 'mfa_required'; END IF;

  IF NOT EXISTS (
    SELECT 1 FROM mandates m WHERE m.id = NEW.mandate_id AND is_voting_role(m.role)
  ) THEN
    RAISE EXCEPTION 'not_a_voting_member';
  END IF;

  SELECT s.id, s.kind INTO v_session, v_kind
  FROM votes v JOIN sessions s ON s.id = v.session_id WHERE v.id = NEW.vote_id;
  IF v_kind IS DISTINCT FROM 'circular' AND NOT EXISTS (
    SELECT 1 FROM attendance a
    WHERE a.session_id = v_session AND a.mandate_id = NEW.mandate_id AND a.status IN ('present', 'late')
  ) THEN
    RAISE EXCEPTION 'not_checked_in';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION guard_voting_mandate() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION cast_deciding_vote(p_vote_id UUID, p_choice TEXT)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE v_result TEXT; v_term UUID;
BEGIN
  IF p_choice NOT IN ('for', 'against') THEN RAISE EXCEPTION 'invalid_choice'; END IF;
  SELECT v.result, s.term_id INTO v_result, v_term
  FROM votes v JOIN sessions s ON s.id = v.session_id WHERE v.id = p_vote_id;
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

DROP POLICY IF EXISTS "audit_read" ON audit_log;
CREATE POLICY "audit_read" ON audit_log FOR SELECT TO authenticated
  USING (
    user_has_org_access(org_id) AND (is_platform_admin() OR EXISTS (
      SELECT 1 FROM mandates m
      JOIN terms t ON t.id = m.term_id
      JOIN organs o ON o.id = t.organ_id
      WHERE o.org_id = audit_log.org_id AND m.profile_id = auth.uid()
        AND m.role IN ('admin', 'chair', 'auditor') AND m.is_active
    ))
  );

DROP POLICY IF EXISTS "receipt_read" ON secret_ballot_receipts;
CREATE POLICY "receipt_read" ON secret_ballot_receipts FOR SELECT TO authenticated
  USING (
    EXISTS (SELECT 1 FROM mandates m WHERE m.id = secret_ballot_receipts.mandate_id AND m.profile_id = auth.uid())
    OR EXISTS (SELECT 1 FROM votes v JOIN sessions s ON s.id = v.session_id
               WHERE v.id = secret_ballot_receipts.vote_id AND user_is_term_kr(s.term_id))
  );
