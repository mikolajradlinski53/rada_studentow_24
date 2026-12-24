-- RadaStudentów24 — Migration 059: public portal of a council
--
-- /{org}/portal, no sign-in. OFF until an org admin turns sections on, because
-- it shows people's names to everyone:
--   sittings  - dates, approved agenda, announced results
--   members   - names and roles of the active term (never e-mails)
--   protocols - protocols marked "published" (they name who voted how)
-- Only the two functions below hand anything out. Drafts, trial sittings,
-- circular votes, unapproved items and unannounced results never leave.

ALTER TABLE organizations ADD COLUMN IF NOT EXISTS portal_sections TEXT[] NOT NULL DEFAULT '{}'
  CHECK (portal_sections <@ ARRAY['sittings', 'members', 'protocols']::text[]);

-- A remote sitting may keep its meeting link in "location": never public.
CREATE OR REPLACE FUNCTION public_location(p_location TEXT, p_mode TEXT)
RETURNS TEXT LANGUAGE sql IMMUTABLE SET search_path = public
AS $$ SELECT CASE WHEN p_mode = 'remote' OR p_location ~* '(://|www\.|zoom|teams|meet\.)' THEN NULL ELSE nullif(trim(p_location), '') END; $$;
REVOKE ALL ON FUNCTION public_location(TEXT, TEXT) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public_portal(p_slug TEXT)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE g organizations%ROWTYPE;
BEGIN
  SELECT * INTO g FROM organizations WHERE slug = p_slug;
  IF g.id IS NULL OR g.portal_sections = '{}' THEN RETURN NULL; END IF;

  RETURN jsonb_build_object(
    'name', g.name,
    'sittings', CASE WHEN 'sittings' = ANY (g.portal_sections) THEN (
      SELECT coalesce(jsonb_agg(jsonb_build_object('id', q.id, 'title', q.title, 'at', q.scheduled_at, 'status', q.status,
        -- a forgotten sitting from last month is not "upcoming"
        'upcoming', q.status = 'in_progress' OR (q.status = 'scheduled' AND q.scheduled_at > now() - interval '12 hours'),
        'location', public_location(q.location, q.mode), 'stream', q.stream_url IS NOT NULL) ORDER BY q.scheduled_at DESC), '[]'::jsonb)
      FROM (
        SELECT s.* FROM sessions s JOIN organs o ON o.id = s.organ_id
        WHERE o.org_id = g.id AND s.kind = 'sitting' AND s.trial_seats IS NULL AND s.status <> 'draft'
        ORDER BY s.scheduled_at DESC LIMIT 30) q) END,
    'members', CASE WHEN 'members' = ANY (g.portal_sections) THEN (
      SELECT coalesce(jsonb_agg(jsonb_build_object('name', p.full_name, 'role', m.role) ORDER BY p.full_name), '[]'::jsonb)
      FROM mandates m JOIN terms t ON t.id = m.term_id JOIN organs o ON o.id = t.organ_id JOIN profiles p ON p.id = m.profile_id
      WHERE o.org_id = g.id AND t.is_active AND m.is_active AND m.role IN ('chair', 'member', 'secretary', 'auditor')) END
  );
END;
$$;

CREATE OR REPLACE FUNCTION public_sitting(p_slug TEXT, p_session_id UUID)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE g organizations%ROWTYPE; s sessions%ROWTYPE;
BEGIN
  SELECT * INTO g FROM organizations WHERE slug = p_slug;
  IF g.id IS NULL OR NOT 'sittings' = ANY (g.portal_sections) THEN RETURN NULL; END IF;
  SELECT x.* INTO s FROM sessions x JOIN organs o ON o.id = x.organ_id
  WHERE x.id = p_session_id AND o.org_id = g.id AND x.kind = 'sitting' AND x.trial_seats IS NULL AND x.status <> 'draft';
  IF s.id IS NULL THEN RETURN NULL; END IF;

  RETURN jsonb_build_object(
    'name', g.name, 'title', s.title, 'at', s.scheduled_at, 'status', s.status,
    'location', public_location(s.location, s.mode), 'stream', s.stream_url IS NOT NULL,
    'agenda', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'title', a.title) ORDER BY a.position), '[]'::jsonb)
      FROM agenda_items a WHERE a.session_id = s.id AND a.approval_status = 'approved'),
    'results', (SELECT coalesce(jsonb_agg(jsonb_build_object(
        'id', v.id, 'item', a.id, 'title', v.title, 'kind', v.vote_kind, 'result', v.result,
        'for', v.votes_for, 'against', v.votes_against, 'abstain', v.votes_abstain,
        'seats', v.seats, 'cast', v.secret_cast_count, 'election_rule', v.election_rule,
        'resolution', (SELECT jsonb_build_object('id', r.id, 'signature', r.signature) FROM resolutions r
          WHERE r.vote_id = v.id AND r.status = 'published' LIMIT 1),
        'candidates', CASE WHEN v.vote_kind = 'election' THEN (
          SELECT jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'votes', coalesce(t.votes, 0)) ORDER BY c.position)
          FROM vote_candidates c LEFT JOIN candidate_tallies t ON t.candidate_id = c.id WHERE c.vote_id = v.id) END
      ) ORDER BY v.results_announced_at), '[]'::jsonb)
      FROM votes v LEFT JOIN agenda_items a ON a.id = v.agenda_item_id AND a.approval_status = 'approved'
      WHERE v.session_id = s.id AND v.status = 'closed' AND v.results_announced_at IS NOT NULL AND v.floor_request_id IS NULL
        AND (v.agenda_item_id IS NULL OR a.id IS NOT NULL)),
    'protocol', CASE WHEN 'protocols' = ANY (g.portal_sections) THEN (
      SELECT p.body FROM protocols p WHERE p.session_id = s.id AND p.status = 'published') END
  );
END;
$$;

REVOKE ALL ON FUNCTION public_portal(TEXT), public_sitting(TEXT, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public_portal(TEXT), public_sitting(TEXT, UUID) TO anon, authenticated;
