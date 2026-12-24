'use server';

import { revalidatePath } from 'next/cache';
import { ensureSupportToken } from '@/lib/petitions';
import { createServerSupabase } from '@/lib/supabase/server';

export type SubmitState = { sent?: true; error?: string };

export async function submitPetition(slug: string, _prev: SubmitState, form: FormData): Promise<SubmitState> {
  const text = (name: string) => String(form.get(name) ?? '').trim();
  // Hidden from people; bots fill it in.
  if (text('website')) return { sent: true };
  const title = text('title');
  const body = text('body');
  if (title.length < 5 || title.length > 150) return { error: 'Tytuł musi mieć od 5 do 150 znaków.' };
  if (body.length < 20 || body.length > 5000) return { error: 'Treść musi mieć od 20 do 5000 znaków.' };

  const supabase = await createServerSupabase();
  const { error } = await supabase.rpc('submit_petition', { p_slug: slug, p_title: title, p_body: body, p_contact: text('contact').slice(0, 200) });
  if (error) {
    return { error: error.message.includes('too_many_waiting')
      ? 'Rada ma teraz dużo nieprzejrzanych petycji. Spróbuj za kilka dni.' : 'Nie udało się wysłać petycji. Spróbuj ponownie.' };
  }
  return { sent: true };
}

export async function supportPetition(slug: string, id: string): Promise<{ error?: string }> {
  const token = await ensureSupportToken();
  const supabase = await createServerSupabase();
  const { error } = await supabase.rpc('support_petition', { p_id: id, p_token: token });
  if (error) return { error: 'Nie udało się zapisać poparcia.' };
  revalidatePath(`/${slug}/petycje`, 'layout');
  return {};
}
