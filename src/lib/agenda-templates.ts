import type { SupabaseClient } from '@supabase/supabase-js';
import type { AgendaItem } from '@/types/database';

export type AgendaStart = 'fixed' | 'previous' | 'empty';
export type DraftItem = Pick<AgendaItem, 'title' | 'item_type' | 'vote_type'>;

export const FIXED_AGENDA: DraftItem[] = [
  { title: 'Otwarcie posiedzenia i stwierdzenie kworum', item_type: 'procedural', vote_type: null },
  { title: 'Przyjęcie protokołu z poprzedniego posiedzenia', item_type: 'procedural', vote_type: null },
  { title: 'Wolne wnioski', item_type: 'discussion', vote_type: null },
];

/** The latest real sitting of the council that has an agenda: titles and kinds only, no drafts or files. */
export async function previousAgenda(supabase: SupabaseClient, slug: string): Promise<{ title: string; items: DraftItem[] } | null> {
  const { data } = await supabase.from('sessions')
    .select('title, organs!inner(organizations!inner(slug)), agenda_items!inner(title, item_type, vote_type, position)')
    .eq('organs.organizations.slug', slug).eq('kind', 'sitting').is('trial_seats', null).neq('status', 'cancelled')
    .order('scheduled_at', { ascending: false }).limit(1).maybeSingle();
  if (!data) return null;
  const items = (data.agenda_items as (DraftItem & { position: number })[]).sort((a, b) => a.position - b.position);
  return { title: data.title as string, items: items.map(({ title, item_type, vote_type }) => ({ title, item_type, vote_type })) };
}
