-- RadaStudentów24 — Migration 061: students' petitions
--
-- Anyone may send one from the public page (portal section "petitions", off by
-- default). It stays unseen until the chair or an admin publishes it. Support is
-- anonymous and only indicative: one per browser, no names or e-mails, because
-- without outgoing mail nobody could confirm them. The hash of the browser's
-- token includes the petition, so supports can't be tied together.
-- "contact" is for the council only and disappears 30 days after the case ends.

ALTER TABLE organizations DROP CONSTRAINT IF EXISTS organizations_portal_sections_check;
ALTER TABLE organizations ADD CONSTRAINT organizations_portal_sections_check
  CHECK (portal_sections <@ ARRAY['sittings', 'members', 'protocols', 'petitions']::text[]);

CREATE TABLE IF NOT EXISTS petitions (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  title        TEXT NOT NULL CHECK (char_length(btrim(title)) BETWEEN 5 AND 150),
  body         TEXT NOT NULL CHECK (char_length(btrim(body)) BETWEEN 20 AND 5000),
  contact      TEXT CHECK (char_length(contact) <= 200),
  status       TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'published', 'answered', 'rejected')),
  answer       TEXT CHECK (char_length(answer) <= 5000),
  session_id   UUID REFERENCES sessions(id) ON DELETE SET NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  published_at TIMESTAMPTZ,
  closed_at    TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS petitions_org_idx ON petitions (org_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS petitions_session_idx ON petitions (session_id);

CREATE TABLE IF NOT EXISTS petition_supports (
  petition_id UUID NOT NULL REFERENCES petitions(id) ON DELETE CASCADE,
  token_hash  TEXT NOT NULL,
  PRIMARY KEY (petition_id, token_hash)
);

-- Chair or admin of any active term of the organisation.
CREATE OR REPLACE FUNCTION user_can_manage_org(p_org_id UUID)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT EXISTS (SELECT 1 FROM terms t JOIN organs o ON o.id = t.organ_id
    WHERE o.org_id = p_org_id AND t.is_active AND user_can_manage_term(t.id));
$$;
REVOKE ALL ON FUNCTION user_can_manage_org(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION user_can_manage_org(UUID) TO authenticated;

-- Read only, and only by them. Every change goes through the functions below,
-- so nobody rewrites what a student sent.
ALTER TABLE petitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE petition_supports ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON petitions, petition_supports FROM PUBLIC, anon, authenticated;
GRANT SELECT ON petitions TO authenticated;
CREATE POLICY "petition_read" ON petitions FOR SELECT TO authenticated USING (user_can_manage_org(org_id));

CREATE OR REPLACE FUNCTION submit_petition(p_slug TEXT, p_title TEXT, p_body TEXT, p_contact TEXT DEFAULT NULL)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE v_org UUID;
BEGIN
  SELECT id INTO v_org FROM organizations WHERE slug = p_slug AND 'petitions' = ANY (portal_sections) FOR UPDATE;
  IF v_org IS NULL THEN RAISE EXCEPTION 'petitions_off'; END IF;
  -- A flood stops here instead of burying the council.
  IF (SELECT count(*) FROM petitions WHERE org_id = v_org AND status = 'new') >= 100 THEN RAISE EXCEPTION 'too_many_waiting'; END IF;
  INSERT INTO petitions (org_id, title, body, contact)
  VALUES (v_org, btrim(p_title), btrim(p_body), nullif(btrim(p_contact), ''));
END;
$$;

CREATE OR REPLACE FUNCTION support_petition(p_id UUID, p_token UUID)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF p_token IS NULL OR NOT EXISTS (
    SELECT 1 FROM petitions p JOIN organizations g ON g.id = p.org_id
    WHERE p.id = p_id AND p.status = 'published' AND 'petitions' = ANY (g.portal_sections)
  ) THEN RAISE EXCEPTION 'petition_not_open'; END IF;
  INSERT INTO petition_supports (petition_id, token_hash)
  VALUES (p_id, encode(sha256(convert_to(p_id::text || p_token::text, 'UTF8')), 'hex')) ON CONFLICT DO NOTHING;
END;
$$;

-- What everyone sees; p_token says whether this browser has already supported.
CREATE OR REPLACE FUNCTION public_petitions(p_slug TEXT, p_id UUID DEFAULT NULL, p_token UUID DEFAULT NULL)
RETURNS JSONB LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT jsonb_build_object('name', g.name, 'petitions', (
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'id', p.id, 'title', p.title, 'body', p.body, 'status', p.status, 'answer', p.answer, 'published_at', p.published_at,
      'supports', p.supports,
      'supported', p_token IS NOT NULL AND EXISTS (SELECT 1 FROM petition_supports x WHERE x.petition_id = p.id
        AND x.token_hash = encode(sha256(convert_to(p.id::text || p_token::text, 'UTF8')), 'hex')),
      'sitting', CASE WHEN 'sittings' = ANY (g.portal_sections) THEN (
        SELECT jsonb_build_object('id', s.id, 'title', s.title, 'at', s.scheduled_at) FROM sessions s
        WHERE s.id = p.session_id AND s.kind = 'sitting' AND s.trial_seats IS NULL AND s.status <> 'draft') END
    ) ORDER BY p.status = 'answered', p.supports DESC, p.published_at DESC), '[]'::jsonb)
    FROM (
      SELECT q.*, (SELECT count(*) FROM petition_supports x WHERE x.petition_id = q.id)::int AS supports FROM petitions q
      WHERE q.org_id = g.id AND q.status IN ('published', 'answered') AND (p_id IS NULL OR q.id = p_id)
      ORDER BY q.published_at DESC LIMIT 100) p))
  FROM organizations g WHERE g.slug = p_slug AND 'petitions' = ANY (g.portal_sections);
$$;

-- new -> published / rejected; published -> answered / rejected; an answer may be corrected.
CREATE OR REPLACE FUNCTION decide_petition(p_id UUID, p_status TEXT, p_answer TEXT DEFAULT NULL)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE r petitions%ROWTYPE;
BEGIN
  SELECT * INTO r FROM petitions WHERE id = p_id FOR UPDATE;
  IF r.id IS NULL OR NOT user_can_manage_org(r.org_id) THEN RAISE EXCEPTION 'not_authorized'; END IF;
  IF NOT coalesce((r.status, p_status) IN (('new', 'published'), ('new', 'rejected'), ('published', 'answered'), ('published', 'rejected'), ('answered', 'answered')), FALSE) THEN
    RAISE EXCEPTION 'wrong_step';
  END IF;
  IF p_status = 'answered' AND nullif(btrim(p_answer), '') IS NULL THEN RAISE EXCEPTION 'answer_required'; END IF;

  UPDATE petitions SET status = p_status,
    answer = CASE WHEN p_status = 'answered' THEN btrim(p_answer) END,
    published_at = CASE WHEN p_status = 'published' THEN now() ELSE published_at END,
    closed_at = CASE WHEN p_status IN ('answered', 'rejected') THEN coalesce(closed_at, now()) END
  WHERE id = p_id;
  INSERT INTO audit_log (org_id, actor_id, action, target_type, target_id, metadata)
  VALUES (r.org_id, auth.uid(), 'petition.' || p_status, 'petition', p_id, jsonb_build_object('item', r.title));
END;
$$;

-- Puts a published petition on the agenda of a coming sitting; the KR reviews the item as any other.
CREATE OR REPLACE FUNCTION set_petition_sitting(p_id UUID, p_session_id UUID)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM petitions p JOIN organs o ON o.org_id = p.org_id JOIN sessions s ON s.organ_id = o.id
    WHERE p.id = p_id AND s.id = p_session_id AND p.status = 'published' AND s.kind = 'sitting' AND s.trial_seats IS NULL
      AND user_can_manage_org(p.org_id) AND user_can_manage_session(s.id)
  ) THEN RAISE EXCEPTION 'not_authorized'; END IF;
  UPDATE petitions SET session_id = p_session_id WHERE id = p_id;
END;
$$;

-- Daily, from the reminders cron (service role only).
CREATE OR REPLACE FUNCTION forget_petition_contacts()
RETURNS INT LANGUAGE sql SECURITY DEFINER SET search_path = public
AS $$
  WITH x AS (UPDATE petitions SET contact = NULL WHERE contact IS NOT NULL AND closed_at < now() - interval '30 days' RETURNING 1)
  SELECT count(*)::int FROM x;
$$;

REVOKE ALL ON FUNCTION submit_petition(TEXT, TEXT, TEXT, TEXT), support_petition(UUID, UUID), public_petitions(TEXT, UUID, UUID),
  decide_petition(UUID, TEXT, TEXT), set_petition_sitting(UUID, UUID), forget_petition_contacts() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION submit_petition(TEXT, TEXT, TEXT, TEXT), support_petition(UUID, UUID), public_petitions(TEXT, UUID, UUID) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION decide_petition(UUID, TEXT, TEXT), set_petition_sitting(UUID, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION forget_petition_contacts() TO service_role;
