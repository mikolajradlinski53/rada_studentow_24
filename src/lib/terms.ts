import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';

export type TermRow = { id: string; label: string; is_active: boolean; ends_at: string };

/** Every term of the organ, the newest first. */
export async function loadTerms(supabase: SupabaseClient, organId: string): Promise<TermRow[]> {
  const { data } = await supabase.from('terms').select('id, label, is_active, ends_at').eq('organ_id', organId)
    .order('starts_at', { ascending: false });
  return (data as TermRow[] | null) ?? [];
}
