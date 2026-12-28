-- RadaStudentów24 — Migration 070: votes taken on paper
--
-- When the network is gone the council votes on the printed set. Afterwards the
-- chair enters the result: names and choices of an open vote, only the counts of
-- a secret one. From there it is a vote like any other (quorum, the KR's
-- announcement, resolution, minutes), marked as taken on paper.

ALTER TABLE votes ADD COLUMN IF NOT EXISTS on_paper BOOLEAN NOT NULL DEFAULT false;

-- p_ballots, open:   {"<mandate id>": "for" | "against" | "abstain", ...}
--            secret: {"for": 5, "against": 2, "abstain": 1}
CREATE OR REPLACE FUNCTION record_paper_vote(p_item_id UUID, p_type TEXT, p_ballots JSONB)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE i RECORD; b RECORD; v_id UUID := gen_random_uuid(); v_cast INT; v_for INT; v_against INT; v_abstain INT; v_present INT;
BEGIN
  SELECT a.id, a.session_id, a.title, a.item_type, a.vote_question, s.kind, s.status, o.org_id INTO i
  FROM agenda_items a JOIN sessions s ON s.id = a.session_id JOIN organs o ON o.id = s.organ_id WHERE a.id = p_item_id FOR UPDATE OF a;
  IF i.id IS NULL OR NOT coalesce(user_can_manage_session(i.session_id), false) THEN RAISE EXCEPTION 'not_authorized'; END IF;
  IF p_type IS NULL OR p_type NOT IN ('open', 'secret') OR p_ballots IS NULL OR jsonb_typeof(p_ballots) <> 'object' THEN RAISE EXCEPTION 'bad_ballots'; END IF;
  IF i.kind <> 'sitting' OR i.status <> 'in_progress' OR i.item_type NOT IN ('resolution', 'opinion') THEN RAISE EXCEPTION 'wrong_step'; END IF;
  -- A result, also one waiting for the KR, is not replaced from paper.
  IF EXISTS (SELECT 1 FROM votes v WHERE v.agenda_item_id = p_item_id AND v.amendment_id IS NULL AND v.floor_request_id IS NULL
             AND v.status IN ('open', 'closed') AND v.result IS DISTINCT FROM 'no_quorum') THEN
    RAISE EXCEPTION 'already_voted';
  END IF;

  INSERT INTO votes (id, session_id, agenda_item_id, title, question, vote_type, vote_kind, status, opened_at, on_paper)
  VALUES (v_id, i.session_id, p_item_id, CASE WHEN i.item_type = 'opinion' THEN 'Opinia: ' ELSE 'Głosowanie: ' END || i.title, i.vote_question,
          p_type, CASE WHEN i.item_type = 'opinion' THEN 'opinion' ELSE 'motion' END, 'open', now(), true);

  IF p_type = 'open' THEN
    -- Who may vote and was present is checked by ballots_voting_role.
    FOR b IN SELECT key, value FROM jsonb_each_text(p_ballots) LOOP
      IF b.value IS NULL OR b.value NOT IN ('for', 'against', 'abstain')
         OR NOT EXISTS (SELECT 1 FROM attendance a WHERE a.session_id = i.session_id AND a.mandate_id::text = b.key) THEN
        RAISE EXCEPTION 'bad_ballots';
      END IF;
      INSERT INTO ballots (vote_id, mandate_id, choice) VALUES (v_id, b.key::uuid, b.value);
    END LOOP;
    SELECT count(*) INTO v_cast FROM ballots WHERE vote_id = v_id;
  ELSE
    IF EXISTS (SELECT 1 FROM jsonb_each_text(p_ballots) x WHERE x.key NOT IN ('for', 'against', 'abstain') OR x.value IS NULL OR x.value !~ '^\d{1,3}$') THEN
      RAISE EXCEPTION 'bad_ballots';
    END IF;
    v_for := coalesce((p_ballots->>'for')::int, 0);
    v_against := coalesce((p_ballots->>'against')::int, 0);
    v_abstain := coalesce((p_ballots->>'abstain')::int, 0);
    v_cast := v_for + v_against + v_abstain;
    SELECT count(*) INTO v_present FROM attendance a JOIN mandates m ON m.id = a.mandate_id
    WHERE a.session_id = i.session_id AND a.status IN ('present', 'late') AND is_voting_role(m.role);
    IF v_cast > v_present THEN RAISE EXCEPTION 'more_ballots_than_present'; END IF;
    INSERT INTO secret_tallies (vote_id, votes_for, votes_against, votes_abstain) VALUES (v_id, v_for, v_against, v_abstain);
  END IF;
  IF v_cast = 0 THEN RAISE EXCEPTION 'bad_ballots'; END IF;

  UPDATE votes SET secret_cast_count = v_cast WHERE id = v_id;
  INSERT INTO audit_log (org_id, actor_id, action, target_type, target_id, metadata)
  VALUES (i.org_id, auth.uid(), 'vote.paper', 'vote', v_id, jsonb_build_object('item', i.title, 'vote_type', p_type));
  PERFORM tally_vote(v_id);
  RETURN v_id;
END;
$$;
REVOKE ALL ON FUNCTION record_paper_vote(UUID, TEXT, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION record_paper_vote(UUID, TEXT, JSONB) TO authenticated;
