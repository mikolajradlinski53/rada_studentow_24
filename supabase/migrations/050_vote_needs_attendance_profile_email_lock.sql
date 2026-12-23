-- RadaStudentów24 — Migration 050: a vote needs attendance; profile email is read-only
--
-- 1. Only the UI hid the ballot from someone not checked in: cast_ballot /
--    cast_election_ballots accepted any seat holder of the term. An absent
--    councillor could vote through the API without counting to the quorum.
--    Every ballot path inserts into ballots or secret_ballot_receipts, so the
--    check lives in their shared trigger (as the role check, migration 032).
--    Circular votes have no attendance and stay exempt.
--
-- 2. profile_update_own let users change any column of their own row, also
--    email. Committees (044) and password / guest-link issuing look people up
--    by profiles.email, so taking someone's address meant taking their seat on
--    the Komisja Skrutacyjna. The API may now change only name and avatar.

CREATE OR REPLACE FUNCTION guard_voting_mandate()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE v_session UUID; v_kind TEXT;
BEGIN
  IF NEW.mandate_id IS NULL THEN RETURN NEW; END IF;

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

REVOKE UPDATE ON profiles FROM authenticated;
GRANT UPDATE (full_name, avatar_url) ON profiles TO authenticated;
