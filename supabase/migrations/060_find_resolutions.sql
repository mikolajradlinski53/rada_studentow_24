-- RadaStudentów24 — Migration 060: "have we already resolved this?"
--
-- Finds resolutions from every term, best match first. Words match by their
-- trigrams, so Polish endings and small typos don't matter ("budżet" finds
-- "budżetu"). SECURITY INVOKER on purpose: resolutions' own RLS decides what
-- the caller sees (members: their council's; visitors: published only).

CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA extensions;

CREATE OR REPLACE FUNCTION plain_text(p TEXT)
RETURNS TEXT LANGUAGE sql IMMUTABLE SET search_path = public
AS $$ SELECT translate(lower(coalesce(p, '')), 'ąćęłńóśźż', 'acelnoszz'); $$;

CREATE OR REPLACE FUNCTION find_resolutions(p_slug TEXT, p_query TEXT, p_limit INT DEFAULT 50, p_published_only BOOLEAN DEFAULT FALSE)
RETURNS TABLE (id UUID, signature TEXT, title TEXT, status TEXT, term_id UUID, signed_at TIMESTAMPTZ, score REAL)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public, extensions
AS $$
  WITH words AS (
    SELECT DISTINCT w FROM regexp_split_to_table(plain_text(left(p_query, 200)), '[^a-z0-9]+') w WHERE length(w) >= 3
  ), picked AS (
    -- Words every resolution has say nothing, unless there are no others.
    SELECT w FROM words WHERE w NOT IN ('uchwala', 'uchwaly', 'uchwale', 'rada', 'rady', 'sprawie', 'sprawa', 'przyjecia', 'przyjecie',
      'zatwierdzenia', 'zatwierdzenie', 'wyrazenia', 'oraz', 'dla', 'nad', 'pod', 'przez')
  ), used AS (
    SELECT w FROM picked UNION SELECT w FROM words WHERE NOT EXISTS (SELECT 1 FROM picked)
  ), rated AS (
    SELECT r.id, r.signature, r.title, r.status, r.term_id, r.signed_at, r.number,
      CASE WHEN length(trim(p_query)) >= 1 AND position(plain_text(trim(p_query)) IN plain_text(r.signature)) > 0 THEN 2
        ELSE coalesce((SELECT avg(greatest(
          word_similarity(u.w, plain_text(r.title)),
          0.9 * word_similarity(u.w, plain_text(r.body)))) FROM used u), 0) END::real AS score
    FROM resolutions r JOIN organizations g ON g.id = r.org_id
    WHERE g.slug = p_slug AND (NOT p_published_only OR r.status = 'published')
  )
  SELECT x.id, x.signature, x.title, x.status, x.term_id, x.signed_at, x.score FROM rated x
  WHERE x.score >= 0.6 ORDER BY x.score DESC, x.signed_at DESC NULLS LAST, x.number DESC
  LIMIT least(greatest(coalesce(p_limit, 50), 1), 100);
$$;

REVOKE ALL ON FUNCTION plain_text(TEXT), find_resolutions(TEXT, TEXT, INT, BOOLEAN) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION plain_text(TEXT), find_resolutions(TEXT, TEXT, INT, BOOLEAN) TO anon, authenticated;
