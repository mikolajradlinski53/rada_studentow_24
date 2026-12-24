-- RadaStudentów24 - Migration 057
--   1. Elections: the rule is chosen when they open (most votes / more than half of
--      the ballots) and can't change afterwards. Who won: src/lib/election.ts.
--   2. broadcast_state(): what happens now, for people watching the public stream.

ALTER TABLE votes ADD COLUMN IF NOT EXISTS election_rule TEXT NOT NULL DEFAULT 'plurality';
ALTER TABLE votes DROP CONSTRAINT IF EXISTS votes_election_rule_check;
ALTER TABLE votes ADD CONSTRAINT votes_election_rule_check CHECK (election_rule IN ('plurality', 'absolute'));

CREATE OR REPLACE FUNCTION guard_vote_integrity()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status IS DISTINCT FROM 'open'
       OR coalesce(NEW.votes_for, 0) <> 0 OR coalesce(NEW.votes_against, 0) <> 0 OR coalesce(NEW.votes_abstain, 0) <> 0
       OR coalesce(NEW.secret_cast_count, 0) <> 0 OR NEW.result IS NOT NULL
       OR NEW.results_announced_at IS NOT NULL OR NEW.announced_by IS NOT NULL THEN
      RAISE EXCEPTION 'vote_must_start_open_and_empty';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'closed' THEN
    RAISE EXCEPTION 'vote_closed_is_final';
  END IF;
  IF NEW.votes_for IS DISTINCT FROM OLD.votes_for
     OR NEW.votes_against IS DISTINCT FROM OLD.votes_against
     OR NEW.votes_abstain IS DISTINCT FROM OLD.votes_abstain
     OR NEW.secret_cast_count IS DISTINCT FROM OLD.secret_cast_count
     OR NEW.total_eligible IS DISTINCT FROM OLD.total_eligible
     OR NEW.result IS DISTINCT FROM OLD.result
     OR NEW.vote_type IS DISTINCT FROM OLD.vote_type
     OR NEW.vote_kind IS DISTINCT FROM OLD.vote_kind
     OR NEW.seats IS DISTINCT FROM OLD.seats
     OR NEW.election_rule IS DISTINCT FROM OLD.election_rule
     OR NEW.session_id IS DISTINCT FROM OLD.session_id
     OR NEW.results_announced_at IS DISTINCT FROM OLD.results_announced_at
     OR NEW.announced_by IS DISTINCT FROM OLD.announced_by THEN
    RAISE EXCEPTION 'vote_results_read_only';
  END IF;
  -- Ending a vote goes through tally_vote() (it may hold the result for the KR).
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'use_tally_vote_to_close';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION scrutiny_state(p_session_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT user_is_session_auditor(p_session_id) THEN RAISE EXCEPTION 'not_authorized'; END IF;

  RETURN (
    SELECT jsonb_build_object(
      'session', jsonb_build_object('id', s.id, 'title', s.title, 'status', s.status,
        'scheduled_at', s.scheduled_at, 'org_name', g.name, 'org_slug', g.slug),
      'quorum', calculate_quorum(s.id),
      'current_item', (SELECT a.title FROM agenda_items a WHERE a.session_id = s.id AND a.status = 'in_progress' LIMIT 1),
      'committee', coalesce((SELECT jsonb_agg(coalesce(nullif(k.full_name, ''), p.full_name, k.email) ORDER BY k.created_at)
        FROM session_scrutineers k LEFT JOIN profiles p ON p.id = k.profile_id WHERE k.session_id = s.id), '[]'::jsonb),
      'open_vote', (SELECT jsonb_build_object('id', v.id, 'title', v.title, 'question', v.question,
          'vote_kind', v.vote_kind, 'vote_type', v.vote_type, 'cast', v.secret_cast_count)
        FROM votes v WHERE v.session_id = s.id AND v.status = 'open' ORDER BY v.opened_at DESC LIMIT 1),
      -- Ended, waiting for the announcement: the result only this committee sees.
      'pending', coalesce((SELECT jsonb_agg(jsonb_build_object(
          'id', v.id, 'title', v.title, 'question', v.question, 'vote_kind', v.vote_kind,
          'vote_type', v.vote_type, 'cast', v.secret_cast_count, 'seats', v.seats, 'election_rule', v.election_rule,
          'result', (SELECT to_jsonb(r) - 'vote_id' - 'computed_at' FROM vote_pending_results r WHERE r.vote_id = v.id),
          'candidates', CASE WHEN v.vote_kind = 'election' THEN coalesce((
            SELECT jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'votes', coalesce(ct.votes, 0))
                             ORDER BY coalesce(ct.votes, 0) DESC, c.position)
            FROM vote_candidates c LEFT JOIN candidate_tallies ct ON ct.candidate_id = c.id
            WHERE c.vote_id = v.id), '[]'::jsonb) END
        ) ORDER BY v.closed_at)
        FROM votes v WHERE v.session_id = s.id AND v.status = 'closed' AND v.results_announced_at IS NULL), '[]'::jsonb),
      'announced', coalesce((SELECT jsonb_agg(jsonb_build_object(
          'id', v.id, 'title', v.title, 'vote_kind', v.vote_kind, 'result', v.result,
          'votes_for', v.votes_for, 'votes_against', v.votes_against, 'votes_abstain', v.votes_abstain,
          'cast', v.secret_cast_count, 'announced_at', v.results_announced_at
        ) ORDER BY v.results_announced_at DESC)
        FROM votes v WHERE v.session_id = s.id AND v.status = 'closed' AND v.results_announced_at IS NOT NULL), '[]'::jsonb)
    )
    FROM sessions s JOIN organs o ON o.id = s.organ_id JOIN organizations g ON g.id = o.org_id
    WHERE s.id = p_session_id
  );
END;
$$;

-- Public on purpose (no login), and only for a sitting whose stream the chair
-- published. No named votes, no result before it is announced, no hidden agenda items.
CREATE OR REPLACE FUNCTION broadcast_state(p_session_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE s RECORD; v RECORD;
BEGIN
  SELECT x.id, x.status, x.on_break_until INTO s FROM sessions x
  WHERE x.id = p_session_id AND x.stream_url IS NOT NULL AND x.kind = 'sitting';
  IF s.id IS NULL THEN RETURN NULL; END IF;

  SELECT * INTO v FROM votes x
  WHERE x.session_id = s.id AND x.status = 'closed' AND x.results_announced_at IS NOT NULL AND x.floor_request_id IS NULL
  ORDER BY x.results_announced_at DESC LIMIT 1;

  RETURN jsonb_build_object(
    'status', s.status,
    'break_until', CASE WHEN s.status = 'in_progress' AND s.on_break_until > now() THEN s.on_break_until END,
    'quorum', CASE WHEN s.status = 'in_progress' THEN calculate_quorum(s.id) END,
    'item', CASE WHEN s.status = 'in_progress' THEN (
      SELECT jsonb_build_object('no', i.no, 'title', i.title) FROM (
        SELECT a.title, a.status, row_number() OVER (ORDER BY a.position) AS no
        FROM agenda_items a WHERE a.session_id = s.id AND a.approval_status = 'approved') i
      WHERE i.status = 'in_progress' ORDER BY i.no LIMIT 1) END,
    'speaker', CASE WHEN s.status = 'in_progress' THEN (
      SELECT p.full_name FROM floor_requests f JOIN mandates m ON m.id = f.mandate_id JOIN profiles p ON p.id = m.profile_id
      WHERE f.session_id = s.id AND f.status = 'speaking' ORDER BY f.called_at DESC LIMIT 1) END,
    'open_vote', (SELECT jsonb_build_object('title', o.title, 'kind', o.vote_kind, 'type', o.vote_type)
      FROM votes o WHERE o.session_id = s.id AND o.status = 'open' ORDER BY o.opened_at DESC LIMIT 1),
    'result', CASE WHEN v.id IS NOT NULL THEN jsonb_build_object(
      'id', v.id, 'title', v.title, 'kind', v.vote_kind, 'result', v.result,
      'for', v.votes_for, 'against', v.votes_against, 'abstain', v.votes_abstain,
      'seats', v.seats, 'cast', v.secret_cast_count, 'election_rule', v.election_rule,
      'candidates', CASE WHEN v.vote_kind = 'election' THEN (
        SELECT jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'votes', coalesce(t.votes, 0)) ORDER BY c.position)
        FROM vote_candidates c LEFT JOIN candidate_tallies t ON t.candidate_id = c.id WHERE c.vote_id = v.id) END) END
  );
END;
$$;
REVOKE ALL ON FUNCTION broadcast_state(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION broadcast_state(UUID) TO anon, authenticated;
