'use server';

import { revalidatePath } from 'next/cache';
import { getOrgContext } from '@/lib/org';
import { createServerSupabase } from '@/lib/supabase/server';
import { buildProtocolMarkdown } from '@/lib/protocol';
import { loadProtocolData } from '@/lib/protocol-data';
import type { ProtocolStatus } from '@/types/database';

type Result = { ok?: true; error?: string };

async function canManage(slug: string, sessionId: string) {
  const ctx = await getOrgContext(slug);
  if (!ctx) return null;
  // Protokolant writes protocols too (RLS: user_can_write_protocol, migration 017).
  if (ctx.role === 'admin' || ctx.role === 'chair' || ctx.role === 'secretary') return ctx;
  // SKW / delegated chair: manages this specific session
  const supabase = await createServerSupabase();
  const { data: { user } } = await supabase.auth.getUser();
  const { data: s } = await supabase.from('sessions').select('chaired_by').eq('id', sessionId).maybeSingle();
  if (s?.chaired_by && s.chaired_by === user?.id) return ctx;
  return null;
}

export async function generateProtocol(slug: string, sessionId: string): Promise<Result & { body?: string }> {
  const ctx = await canManage(slug, sessionId);
  if (!ctx) return { error: 'Brak uprawnień' };

  const supabase = await createServerSupabase();
  const data = await loadProtocolData(supabase, sessionId, ctx.organId).catch((e) => { console.error(e); return undefined; });
  if (data === undefined) return { error: 'Nie udało się wczytać wszystkich danych posiedzenia. Protokół nie został zmieniony, spróbuj ponownie.' };
  if (!data) return { error: 'Nie znaleziono posiedzenia' };
  const body = buildProtocolMarkdown(data);

  const { error } = await supabase
    .from('protocols')
    .upsert({ session_id: sessionId, body, status: 'draft', generated_at: new Date().toISOString() }, { onConflict: 'session_id' });
  if (error) return { error: error.message };

  await supabase.rpc('log_audit', { p_action: 'protocol.generated', p_target_type: 'session', p_target_id: sessionId, p_metadata: {} });
  revalidatePath(`/${slug}/sessions/${sessionId}/protocol`);
  // The editor keeps its own text state - hand it the new document directly.
  return { ok: true, body };
}

export async function saveProtocol(slug: string, sessionId: string, body: string, status: ProtocolStatus): Promise<Result> {
  const ctx = await canManage(slug, sessionId);
  if (!ctx) return { error: 'Brak uprawnień' };

  const supabase = await createServerSupabase();
  const { error } = await supabase.from('protocols').update({ body, status }).eq('session_id', sessionId);
  if (error) return { error: error.message };

  revalidatePath(`/${slug}/sessions/${sessionId}/protocol`);
  return { ok: true };
}
