-- 2FA is now mandatory for superadmins, admins and Komisja Rewizyjna (mfa_role()).
-- Enrolment was confirmed on a live superadmin account first.
-- To lift the requirement in an emergency, return FALSE here again: people who
-- have already enrolled still need their code.

CREATE OR REPLACE FUNCTION mfa_enforced()
RETURNS BOOLEAN LANGUAGE sql IMMUTABLE SET search_path = public
AS $$ SELECT TRUE; $$;
