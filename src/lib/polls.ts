import type { SupabaseClient } from '@supabase/supabase-js';
import { broadcastPush } from '@/lib/push-client';

export type PollOption = { id: string; label: string; position: number; starts_at: string | null };
export type Poll = {
  id: string; title: string; description: string | null; multi: boolean; hide_names: boolean;
  closes_at: string | null; closed_at: string | null; created_at: string; session_id: string | null;
  options: PollOption[];
};
export type Member = { mandateId: string; name: string };

/** The way out for whom no proposed date works: an answer too, unlike silence. */
export const NO_DATE = 'Żaden z tych terminów';

/** Creates a poll with its options and tells the council. Returns false when nothing was saved. */
export async function createPoll(supabase: SupabaseClient, poll: {
  term_id: string; title: string; description?: string | null; multi: boolean; hide_names: boolean; closes_at: string | null;
}, options: { label: string; starts_at?: string | null }[]): Promise<boolean> {
  const { data: { session } } = await supabase.auth.getSession();
  const { data, error } = await supabase.from('polls').insert({ ...poll, created_by: session?.user.id ?? null }).select('id').single();
  if (error || !data) return false;
  const { error: e2 } = await supabase.from('poll_options').insert(options.map((o, position) => ({ ...o, poll_id: data.id, position })));
  if (e2) { await supabase.from('polls').delete().eq('id', data.id); return false; }
  broadcastPush('poll_opened', data.id);
  return true;
}

/** The date most councillors can make; of equal ones the earliest. Past dates don't count. */
export function bestDate(options: PollOption[], coming: (optionId: string) => number, now: number): PollOption | null {
  return options.filter((o) => o.starts_at && Date.parse(o.starts_at) > now && coming(o.id) > 0)
    .sort((a, b) => coming(b.id) - coming(a.id) || Date.parse(a.starts_at!) - Date.parse(b.starts_at!))[0] ?? null;
}
