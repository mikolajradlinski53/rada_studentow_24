-- RadaStudentów24 - Migration 064
-- Apply AFTER the code that came with 063 is live: the version before it still reads
-- these rows directly (its transmission page and the answers "Będę / Nie będę").

-- A sitting with a stream was readable whole by anyone, with its place or meeting link.
-- The page now asks public_stream().
DROP POLICY session_public_stream_read ON sessions;

-- Reasons for absence were sent to every councillor's device. Now: session_rsvp_list().
DROP POLICY rsvp_read ON session_rsvps;
CREATE POLICY rsvp_read ON session_rsvps FOR SELECT USING (
  user_can_manage_session(session_id) OR EXISTS (
    SELECT 1 FROM mandates m JOIN sessions s ON s.term_id = m.term_id
    WHERE m.id = session_rsvps.mandate_id AND s.id = session_rsvps.session_id
      AND m.profile_id = auth.uid() AND m.is_active AND user_in_term(m.term_id)));
