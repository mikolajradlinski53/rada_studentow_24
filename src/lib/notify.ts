/** One stray tap must not cut a vote short: asks when some of those present haven't voted. */
export function confirmEarlyEnd(vote: { secret_cast_count: number }, present: number): boolean {
  const cast = vote.secret_cast_count ?? 0;
  return cast >= present || confirm(`Zagłosowało ${cast} z ${present} obecnych. Zakończyć mimo to?`);
}

/**
 * Supabase writes return { error } instead of throwing - an unchecked failure
 * leaves the user with "I tapped and nothing happened". Use on every write:
 *   if (failed(error, 'Nie udało się zamknąć głosowania.')) return;
 */
export function failed(error: { message?: string; code?: string } | null | undefined, what: string): boolean {
  if (!error) return false;
  console.error(what, error);
  if (typeof window !== 'undefined') {
    // A rule the database enforced (P0001, RLS...) is the whole story - "check your
    // connection" is advice only for a request that never got an answer.
    const network = !error.code || /fetch|network|timeout/i.test(error.message ?? '');
    alert(network ? `${what}\n\nSprawdź połączenie i spróbuj ponownie. Jeśli problem wraca, odśwież stronę.` : what);
  }
  return true;
}
