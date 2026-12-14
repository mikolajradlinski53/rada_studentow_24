-- RadaStudentów24 — Migration 046: auto resolutions after a committee announcement
--
-- 045's trigger numbered the resolution with next_resolution_number(), which
-- (since 019) refuses anyone but the term's admin/chair. A result announced by
-- the Komisja Skrutacyjna (a guest or a councillor) therefore created nothing -
-- only a tie decided by the chair did. Creating the draft is an internal path
-- (who may announce is checked by announce_vote_results), so it bumps the
-- term's counter itself. Then: drafts for votes adopted while 045 was live.

-- The draft resolution of one adopted vote; no-op when it doesn't qualify or exists.
CREATE OR REPLACE FUNCTION create_resolution_for_vote(p_vote_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  x RECORD; v RECORD; v_num INT; v_sig TEXT; v_body TEXT; v_id UUID;
BEGIN
  SELECT * INTO x FROM votes WHERE id = p_vote_id;
  IF x.id IS NULL OR x.result IS DISTINCT FROM 'passed' OR x.results_announced_at IS NULL
     OR x.floor_request_id IS NOT NULL OR x.vote_kind = 'election' THEN
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM resolutions WHERE vote_id = p_vote_id) THEN RETURN; END IF;

  SELECT s.term_id, s.kind, a.item_type, a.title AS item_title, a.description,
         o.org_id, o.short_name, coalesce(o.resolution_prefix, 'Uchwała') AS prefix,
         coalesce(o.resolution_pattern, '{nr}/{kadencja}/{organ}') AS pattern, t.label
    INTO v
  FROM sessions s
  JOIN organs o ON o.id = s.organ_id
  JOIN terms t ON t.id = s.term_id
  LEFT JOIN agenda_items a ON a.id = x.agenda_item_id
  WHERE s.id = x.session_id;

  IF NOT (v.kind = 'circular' OR v.item_type IN ('resolution', 'opinion')) THEN RETURN; END IF;

  UPDATE terms SET resolution_counter = resolution_counter + 1
  WHERE id = v.term_id RETURNING resolution_counter INTO v_num;
  v_sig := btrim(v.prefix || ' ' || replace(replace(replace(v.pattern,
             '{nr}', v_num::text), '{kadencja}', coalesce(v.label, '')), '{organ}', coalesce(v.short_name, '')));
  v_body := '§ 1' || E'\n\n' || coalesce(nullif(btrim(v.description), ''), '[treść uchwały do uzupełnienia]')
         || E'\n\n' || '§ 2' || E'\n\n' || 'Uchwała wchodzi w życie z dniem podjęcia.';

  INSERT INTO resolutions (vote_id, session_id, term_id, org_id, number, signature, title, body, status)
  VALUES (p_vote_id, x.session_id, v.term_id, v.org_id, v_num, v_sig,
          resolution_subject(coalesce(v.item_title, x.title)), v_body, 'draft')
  RETURNING id INTO v_id;

  INSERT INTO audit_log (org_id, actor_id, action, target_type, target_id, metadata)
  VALUES (v.org_id, auth.uid(), 'resolution.created', 'resolution', v_id, jsonb_build_object('signature', v_sig, 'auto', true));
END;
$$;
REVOKE ALL ON FUNCTION create_resolution_for_vote(UUID) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION auto_create_resolution()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Only on the transition into "public and passed".
  IF NEW.result = 'passed' AND NEW.results_announced_at IS NOT NULL
     AND NOT (TG_OP = 'UPDATE' AND OLD.result IS NOT DISTINCT FROM 'passed' AND OLD.results_announced_at IS NOT NULL) THEN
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

-- Backfill: adopted votes announced since 045 went live that got no resolution.
DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN
    SELECT v.id FROM votes v
    WHERE v.result = 'passed' AND v.results_announced_at >= '2026-12-14'
      AND NOT EXISTS (SELECT 1 FROM resolutions x WHERE x.vote_id = v.id)
    ORDER BY v.results_announced_at
  LOOP
    PERFORM create_resolution_for_vote(r.id);
  END LOOP;
END $$;
