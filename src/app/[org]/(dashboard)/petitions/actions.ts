'use server';

import { revalidatePath } from 'next/cache';
import { getOrgContext } from '@/lib/org';
import { createServerSupabase } from '@/lib/supabase/server';

type Result = { error?: string };

async function canManage(slug: string) {
  const ctx = await getOrgContext(slug);
  return ctx && (ctx.role === 'admin' || ctx.role === 'chair') ? ctx : null;
}

export async function decidePetition(slug: string, id: string, status: 'published' | 'answered' | 'rejected', answer?: string): Promise<Result> {
  if (!(await canManage(slug))) return { error: 'Brak uprawnień' };
  const supabase = await createServerSupabase();
  const { error } = await supabase.rpc('decide_petition', { p_id: id, p_status: status, p_answer: answer ?? null });
  if (error) return { error: error.message.includes('wrong_step') ? 'Ktoś już się tym zajął. Odśwież stronę.' : 'Nie udało się zapisać.' };
  revalidatePath(`/${slug}`, 'layout');
  return {};
}

/** Adds the petition to a coming sitting's agenda and links the two. */
export async function putOnAgenda(slug: string, id: string, sessionId: string): Promise<Result> {
  if (!(await canManage(slug))) return { error: 'Brak uprawnień' };
  const supabase = await createServerSupabase();
  const { data: p } = await supabase.from('petitions').select('title, body, session:sessions(status)').eq('id', id).eq('status', 'published').maybeSingle();
  if (!p) return { error: 'Nie znaleziono petycji' };
  const sitting = (p as unknown as { session: { status: string } | null }).session;
  if (sitting && sitting.status !== 'cancelled') return { error: 'Petycja jest już w porządku obrad.' };
  const { data: last } = await supabase.from('agenda_items').select('position').eq('session_id', sessionId)
    .order('position', { ascending: false }).limit(1).maybeSingle();

  // Link first: a refused link must not leave an item behind.
  const { error } = await supabase.rpc('set_petition_sitting', { p_id: id, p_session_id: sessionId });
  if (error) return { error: 'Nie udało się dodać do porządku obrad.' };
  const { error: itemError } = await supabase.from('agenda_items').insert({
    session_id: sessionId, position: (last?.position ?? 0) + 1, title: `Petycja: ${p.title}`, item_type: 'discussion', description: p.body,
  });
  if (itemError) return { error: 'Petycja ma już termin, ale punktu nie udało się dodać. Dodaj go ręcznie na stronie posiedzenia.' };
  revalidatePath(`/${slug}`, 'layout');
  return {};
}
