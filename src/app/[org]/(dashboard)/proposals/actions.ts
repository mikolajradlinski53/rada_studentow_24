'use server';

import { revalidatePath } from 'next/cache';
import { createServerSupabase } from '@/lib/supabase/server';

type Result = { error?: string; id?: string };

// Who may do what is decided by the functions of migration 066.
const REASONS: [string, string][] = [
  ['not_authorized', 'Brak uprawnień.'],
  ['wrong_step', 'Ten projekt jest już na innym etapie. Odśwież stronę.'],
  ['text_required', 'Wpisz tytuł i treść.'],
  ['too_many', 'Masz już 30 otwartych projektów.'],
  ['bad_sitting', 'Projekt można dodać tylko do zaplanowanego posiedzenia.'],
  ['answer_required', 'Napisz, dlaczego.'],
];

async function call(slug: string, fn: string, args: Record<string, unknown>): Promise<Result> {
  const supabase = await createServerSupabase();
  const { data, error } = await supabase.rpc(fn, args);
  if (error) return { error: REASONS.find(([k]) => error.message.includes(k))?.[1] ?? 'Nie udało się zapisać. Spróbuj ponownie.' };
  revalidatePath(`/${slug}`, 'layout');
  return { id: typeof data === 'string' ? data : undefined };
}

export async function saveProposal(slug: string, id: string | null, title: string, body: string, reason: string) {
  return call(slug, 'save_proposal', { p_slug: slug, p_id: id, p_title: title, p_body: body, p_reason: reason });
}
export async function moveProposal(slug: string, id: string, status: 'open' | 'submitted' | 'withdrawn' | 'declined', answer?: string) {
  return call(slug, 'move_proposal', { p_id: id, p_status: status, p_answer: answer ?? null });
}
export async function supportProposal(slug: string, id: string, on: boolean) {
  return call(slug, 'support_proposal', { p_id: id, p_on: on });
}
export async function proposalToAgenda(slug: string, id: string, sessionId: string) {
  return call(slug, 'proposal_to_agenda', { p_id: id, p_session_id: sessionId });
}
