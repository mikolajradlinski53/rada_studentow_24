import 'server-only';
import { cache } from 'react';
import { redirect } from 'next/navigation';
import { createServerSupabase } from '@/lib/supabase/server';

export type MfaStatus = 'ok' | 'verify' | 'enroll';

/** What this session still owes (migration 052). Once per request. */
export const getMfaStatus = cache(async (): Promise<MfaStatus> => {
  const supabase = await createServerSupabase();
  const { data } = await supabase.rpc('mfa_status');
  return data === 'verify' || data === 'enroll' ? data : 'ok';
});

/**
 * The database gives nothing to a session that owes the second factor, which
 * looks like "no access". Call it wherever access came back empty, before saying
 * so; people with access never pay for the extra query.
 */
export async function redirectIfMfaOwed() {
  if ((await getMfaStatus()) !== 'ok') redirect('/weryfikacja');
}
