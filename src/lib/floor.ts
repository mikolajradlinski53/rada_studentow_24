import type { SupabaseClient } from '@supabase/supabase-js';
import { failed } from '@/lib/notify';
import type { FloorRequest, FormalMotionType } from '@/types/database';

const KIND_LABEL: Record<FloorRequest['kind'], string> = {
  speak: 'Zabranie głosu',
  ad_vocem: 'Ad vocem',
  formal: 'Wniosek formalny',
};

export const FORMAL_LABEL: Record<FormalMotionType, string> = {
  break: 'Przerwa',
  extend_time: 'Przedłużenie czasu',
  close_list: 'Zamknięcie listy mówców',
  reconsider: 'Reasumpcja',
  other: 'Inny wniosek',
};

export const TIMED: FormalMotionType[] = ['break', 'extend_time'];

export function requestLabel(r: FloorRequest): string {
  if (r.kind === 'formal') {
    const base = r.formal_type ? FORMAL_LABEL[r.formal_type] : 'Wniosek formalny';
    return TIMED.includes(r.formal_type ?? 'other') && r.minutes ? `${base} (${r.minutes} min)` : base;
  }
  return KIND_LABEL[r.kind];
}

/** One speaker at a time: whoever speaks now ends first. */
export async function giveFloor(supabase: SupabaseClient, sessionId: string, id: string): Promise<boolean> {
  const at = new Date().toISOString();
  const { error: e1 } = await supabase.from('floor_requests').update({ status: 'done', ended_at: at }).eq('session_id', sessionId).eq('status', 'speaking');
  if (failed(e1, 'Nie udało się zakończyć poprzedniej wypowiedzi.')) return false;
  const { error } = await supabase.from('floor_requests').update({ status: 'speaking', called_at: at }).eq('id', id);
  return !failed(error, 'Nie udało się udzielić głosu.');
}

export async function endSpeech(supabase: SupabaseClient, id: string): Promise<boolean> {
  const { error } = await supabase.from('floor_requests').update({ status: 'done', ended_at: new Date().toISOString() }).eq('id', id);
  return !failed(error, 'Nie udało się zakończyć wypowiedzi.');
}
