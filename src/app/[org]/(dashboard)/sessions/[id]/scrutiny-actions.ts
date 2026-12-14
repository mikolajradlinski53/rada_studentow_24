'use server';

import { headers } from 'next/headers';
import { revalidatePath } from 'next/cache';
import { getOrgContext } from '@/lib/org';
import { createServerSupabase } from '@/lib/supabase/server';
import { createAdminSupabase } from '@/lib/supabase/admin';

type ActionResult = { ok?: true; error?: string };

const EMAIL_RE = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;
const ACTIVE = ['draft', 'scheduled', 'in_progress'];

/** The caller manages this sitting of THIS org, and the sitting isn't over. */
async function authorize(slug: string, sessionId: string) {
  const ctx = await getOrgContext(slug);
  if (!ctx) return { error: 'Brak uprawnień' } as const;
  const supabase = await createServerSupabase();
  const [{ data: session }, { data: canManage }] = await Promise.all([
    supabase.from('sessions').select('id, status').eq('id', sessionId).eq('organ_id', ctx.organId).maybeSingle(),
    supabase.rpc('user_can_manage_session', { p_session_id: sessionId }),
  ]);
  if (!session || canManage !== true) return { error: 'Brak uprawnień' } as const;
  if (!ACTIVE.includes(session.status)) return { error: 'Posiedzenie jest zakończone.' } as const;
  return { ctx, supabase };
}

/** Appoint someone to the sitting's Komisja Skrutacyjna (member or guest, by email). */
export async function addScrutineer(slug: string, sessionId: string, rawEmail: string, fullName: string): Promise<ActionResult> {
  const auth = await authorize(slug, sessionId);
  if ('error' in auth) return { error: auth.error };
  const email = rawEmail.trim().toLowerCase();
  if (!EMAIL_RE.test(email)) return { error: 'Niepoprawny adres email' };

  const { error } = await auth.supabase.from('session_scrutineers').insert({
    session_id: sessionId, email, full_name: fullName.trim() || null,
    added_by: (await auth.supabase.auth.getUser()).data.user?.id,
  });
  if (error) return { error: error.code === '23505' ? 'Ta osoba już jest w komisji.' : error.message };

  await auth.supabase.rpc('log_audit', {
    p_action: 'session.scrutineer_added', p_target_type: 'session', p_target_id: sessionId, p_metadata: { email },
  });
  revalidatePath(`/${slug}/sessions/${sessionId}`);
  return { ok: true };
}

export async function removeScrutineer(slug: string, sessionId: string, scrutineerId: string): Promise<ActionResult> {
  const auth = await authorize(slug, sessionId);
  if ('error' in auth) return { error: auth.error };
  const { supabase } = auth;

  // The last member can't leave while results still wait for the announcement.
  const [{ count: members }, { count: pending }] = await Promise.all([
    supabase.from('session_scrutineers').select('id', { count: 'exact', head: true }).eq('session_id', sessionId),
    supabase.from('votes').select('id', { count: 'exact', head: true })
      .eq('session_id', sessionId).eq('status', 'closed').is('results_announced_at', null),
  ]);
  if ((members ?? 0) <= 1 && (pending ?? 0) > 0) {
    return { error: 'Wyniki czekają na ogłoszenie. Najpierw dopisz inną osobę do komisji.' };
  }

  const { data: row, error } = await supabase.from('session_scrutineers')
    .delete().eq('id', scrutineerId).eq('session_id', sessionId).select('email').maybeSingle();
  if (error) return { error: error.message };
  if (row) {
    await supabase.rpc('log_audit', {
      p_action: 'session.scrutineer_removed', p_target_type: 'session', p_target_id: sessionId, p_metadata: { email: row.email },
    });
  }
  revalidatePath(`/${slug}/sessions/${sessionId}`);
  return { ok: true };
}

/**
 * One-time sign-in link for a GUEST member of the committee (no mandate): the
 * account is created for the email if needed, the link logs in once (it expires
 * after about an hour) and the account can do nothing but this committee's job,
 * which ends when the sitting closes.
 *
 * Refused for anyone holding a mandate or platform rights: a login link would let
 * the chair sign in AS that person. Members sign in with their own account.
 */
export async function issueScrutineerLink(slug: string, sessionId: string, scrutineerId: string): Promise<ActionResult & { url?: string }> {
  const auth = await authorize(slug, sessionId);
  if ('error' in auth) return { error: auth.error };
  const { ctx, supabase } = auth;
  const admin = createAdminSupabase();
  if (!admin) return { error: 'Linki wymagają SUPABASE_SERVICE_ROLE_KEY na serwerze.' };

  const { data: row } = await supabase.from('session_scrutineers')
    .select('id, email, full_name, profile_id').eq('id', scrutineerId).eq('session_id', sessionId).maybeSingle();
  if (!row) return { error: 'Nie ma tej osoby w komisji.' };

  const { data: profile } = await admin.from('profiles').select('id').eq('email', row.email).maybeSingle();
  if (profile) {
    const [{ count: mandates }, { data: pa }, { data: elsewhere }] = await Promise.all([
      admin.from('mandates').select('id', { count: 'exact', head: true }).eq('profile_id', profile.id).eq('is_active', true),
      admin.from('platform_admins').select('profile_id').eq('profile_id', profile.id).maybeSingle(),
      // Guest of another org's sitting right now: that org's committee isn't ours to hand out.
      admin.from('session_scrutineers')
        .select('id, sessions!inner(status, organs!inner(org_id))')
        .eq('profile_id', profile.id).in('sessions.status', ACTIVE).neq('sessions.organs.org_id', ctx.org.id).limit(1),
    ]);
    if ((mandates ?? 0) > 0 || pa) {
      return { error: 'Ta osoba ma konto w systemie, loguje się swoim hasłem lub linkiem z maila.' };
    }
    if (elsewhere?.length) return { error: 'Ta osoba jest teraz w komisji innej organizacji. Spróbuj po tamtym posiedzeniu.' };
  } else {
    const { error } = await admin.auth.admin.createUser({
      email: row.email,
      email_confirm: true,
      user_metadata: { full_name: row.full_name ?? undefined, scrutiny_guest: true },
    });
    if (error) return { error: error.message };
  }

  const { data: link, error } = await admin.auth.admin.generateLink({ type: 'magiclink', email: row.email });
  if (error || !link.properties?.hashed_token) return { error: error?.message ?? 'Nie udało się utworzyć linku.' };

  const h = await headers();
  const host = h.get('x-forwarded-host') ?? h.get('host');
  const proto = h.get('x-forwarded-proto') ?? (host?.startsWith('localhost') ? 'http' : 'https');
  const next = `/${slug}/komisja/${sessionId}`;
  const url = `${proto}://${host}/wejscie?t=${encodeURIComponent(link.properties.hashed_token)}&next=${encodeURIComponent(next)}`;

  await supabase.rpc('log_audit', {
    p_action: 'session.scrutineer_link', p_target_type: 'session', p_target_id: sessionId, p_metadata: { email: row.email },
  });
  return { ok: true, url };
}
