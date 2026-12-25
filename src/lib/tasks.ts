import 'server-only';
import { format } from 'date-fns';
import type { SupabaseClient } from '@supabase/supabase-js';
import { PL_TZ } from '@/lib/dates';

export type TaskStatus = 'open' | 'in_progress' | 'done';
export type Task = {
  id: string; title: string; due_on: string | null; status: TaskStatus; status_note: string | null; done_at: string | null;
  assignee_mandate_id: string | null;
  assignee: { profile: { full_name: string | null } | null } | null;
  resolution: { id: string; signature: string } | null;
};
export type Person = { mandateId: string; name: string };

/** "2026-10-14" in Poland, `days` from now. */
export const plDate = (days = 0) => format(new Date(Date.now() + days * 86_400_000), 'yyyy-MM-dd', { in: PL_TZ });

/** Tasks of the term (RLS), nearest deadline first, ones without a date last. An unfinished task moves on
 *  with the term (migration 065), so ask for the running one, also about an old resolution. */
export async function loadTasks(supabase: SupabaseClient, termId: string, only: { resolutionId?: string; openOnly?: boolean } = {}): Promise<Task[]> {
  let q = supabase.from('tasks')
    .select('id, title, due_on, status, status_note, done_at, assignee_mandate_id, assignee:mandates(profile:profiles(full_name)), resolution:resolutions(id, signature)')
    .eq('term_id', termId);
  if (only.resolutionId) q = q.eq('resolution_id', only.resolutionId);
  if (only.openOnly) q = q.neq('status', 'done');
  const { data, error } = await q.order('due_on', { ascending: true, nullsFirst: false }).order('created_at');
  if (error) throw new Error(`tasks: ${error.message}`);
  return data as unknown as Task[];
}

/** Everyone with an active mandate can be made responsible. */
export async function loadPeople(supabase: SupabaseClient, termId: string): Promise<Person[]> {
  const { data } = await supabase.from('mandates').select('id, profile:profiles(full_name)').eq('term_id', termId).eq('is_active', true);
  return ((data ?? []) as unknown as { id: string; profile: { full_name: string | null } | null }[])
    .map((m) => ({ mandateId: m.id, name: m.profile?.full_name ?? '-' }))
    .sort((a, b) => a.name.localeCompare(b.name, 'pl'));
}
