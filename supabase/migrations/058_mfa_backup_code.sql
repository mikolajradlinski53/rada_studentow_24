-- RadaStudentów24 — Migration 058: a backup code for a lost phone
--
-- One strong code (80 bits), shown once and stored only as a hash. Using it
-- removes the lost factor, so the person signs in with the password and connects
-- a new phone; roles that must have 2FA get nothing until they do (mfa_ok()).
-- The row hangs on the factor: turning 2FA off or a reset by a superadmin
-- removes the code too.

CREATE TABLE IF NOT EXISTS mfa_backup_codes (
  profile_id UUID PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
  factor_id  UUID NOT NULL REFERENCES auth.mfa_factors(id) ON DELETE CASCADE,
  code_hash  TEXT NOT NULL,
  failed     INT NOT NULL DEFAULT 0,
  failed_at  TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mfa_backup_codes_factor_idx ON mfa_backup_codes (factor_id);
-- Only the functions below touch it.
ALTER TABLE mfa_backup_codes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON mfa_backup_codes FROM PUBLIC, anon, authenticated;

-- Case, spaces and dashes don't matter: the code is retyped from paper.
CREATE OR REPLACE FUNCTION mfa_backup_hash(p_code TEXT)
RETURNS TEXT LANGUAGE sql IMMUTABLE SET search_path = public
AS $$ SELECT encode(sha256(convert_to(regexp_replace(upper(coalesce(p_code, '')), '[^A-Z0-9]', '', 'g'), 'UTF8')), 'hex'); $$;
REVOKE ALL ON FUNCTION mfa_backup_hash(TEXT) FROM PUBLIC, anon, authenticated;

-- A new code; the previous one stops working. Needs a session that passed 2FA.
CREATE OR REPLACE FUNCTION create_mfa_backup_code()
RETURNS TEXT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_factor UUID; v_code TEXT;
  v_bytes BYTEA := extensions.gen_random_bytes(16);
  v_alphabet CONSTANT TEXT := '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'; -- 32 signs, no look-alikes
BEGIN
  SELECT f.id INTO v_factor FROM auth.mfa_factors f
  WHERE f.user_id = auth.uid() AND f.status = 'verified' ORDER BY f.created_at DESC LIMIT 1;
  IF v_factor IS NULL OR auth.jwt() ->> 'aal' IS DISTINCT FROM 'aal2' THEN RAISE EXCEPTION 'mfa_required'; END IF;

  SELECT string_agg(substr(v_alphabet, (get_byte(v_bytes, i) & 31) + 1, 1) || CASE WHEN i IN (3, 7, 11) THEN '-' ELSE '' END, '' ORDER BY i)
    INTO v_code FROM generate_series(0, 15) i;
  INSERT INTO mfa_backup_codes (profile_id, factor_id, code_hash) VALUES (auth.uid(), v_factor, mfa_backup_hash(v_code))
  ON CONFLICT (profile_id) DO UPDATE SET factor_id = EXCLUDED.factor_id, code_hash = EXCLUDED.code_hash,
    failed = 0, failed_at = NULL, created_at = now();
  RETURN v_code;
END;
$$;

CREATE OR REPLACE FUNCTION has_mfa_backup_code()
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$ SELECT EXISTS (SELECT 1 FROM mfa_backup_codes WHERE profile_id = auth.uid()); $$;

-- 'invalid' / 'locked' (5 misses in 15 minutes), otherwise what the session owes
-- now: 'enroll' or 'ok'. Misses are returned, not raised: an error would roll
-- the counter back.
CREATE OR REPLACE FUNCTION use_mfa_backup_code(p_code TEXT)
RETURNS TEXT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE r mfa_backup_codes%ROWTYPE; v_recent BOOLEAN;
BEGIN
  IF auth.uid() IS NULL OR mfa_status() <> 'verify' THEN RAISE EXCEPTION 'mfa_not_pending'; END IF;
  SELECT * INTO r FROM mfa_backup_codes WHERE profile_id = auth.uid() FOR UPDATE;
  IF NOT FOUND THEN RETURN 'invalid'; END IF;

  v_recent := coalesce(r.failed_at > now() - interval '15 minutes', FALSE);
  IF v_recent AND r.failed >= 5 THEN RETURN 'locked'; END IF;
  IF r.code_hash <> mfa_backup_hash(p_code) THEN
    UPDATE mfa_backup_codes SET failed = CASE WHEN v_recent THEN r.failed + 1 ELSE 1 END, failed_at = now()
    WHERE profile_id = auth.uid();
    RETURN 'invalid';
  END IF;

  DELETE FROM auth.mfa_factors WHERE user_id = auth.uid(); -- the code goes with it
  -- Visible to every org the person sits in.
  INSERT INTO audit_log (org_id, actor_id, action, target_type, target_id, metadata)
  SELECT DISTINCT o.org_id, auth.uid(), 'member.mfa_backup_used', 'member', auth.uid(), '{}'::jsonb
  FROM mandates m JOIN terms t ON t.id = m.term_id JOIN organs o ON o.id = t.organ_id
  WHERE m.profile_id = auth.uid() AND m.is_active AND t.is_active;
  RETURN mfa_status();
END;
$$;

REVOKE ALL ON FUNCTION create_mfa_backup_code(), has_mfa_backup_code(), use_mfa_backup_code(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION create_mfa_backup_code(), has_mfa_backup_code(), use_mfa_backup_code(TEXT) TO authenticated;
