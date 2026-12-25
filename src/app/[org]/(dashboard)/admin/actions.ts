'use server';

import { revalidatePath } from 'next/cache';
import { getOrgContext } from '@/lib/org';
import { createServerSupabase } from '@/lib/supabase/server';
import { createAdminSupabase, generateTempPassword } from '@/lib/supabase/admin';
import type { Role, OrgModule, PortalSection } from '@/types/database';

const ALL_MODULES: OrgModule[] = ['sessions', 'resolutions', 'audit'];

export async function updateBranding(
  slug: string,
  fields: { name: string; accent_color: string; logo_url: string; enabled_modules: OrgModule[] }
): Promise<ActionResult> {
  const ctx = await getOrgContext(slug);
  if (!ctx || ctx.role !== 'admin') return { error: 'Brak uprawnień' };
  if (!fields.name.trim()) return { error: 'Nazwa nie może być pusta' };

  // 'sessions' is the core module and cannot be disabled; keep only known modules.
  const modules = Array.from(new Set<OrgModule>(['sessions', ...fields.enabled_modules.filter((m) => ALL_MODULES.includes(m))]));

  const supabase = await createServerSupabase();
  const { error } = await supabase
    .from('organizations')
    .update({
      name: fields.name.trim(),
      accent_color: fields.accent_color.trim() || null,
      logo_url: fields.logo_url.trim() || null,
      enabled_modules: modules,
    })
    .eq('id', ctx.org.id);
  if (error) return { error: error.message };

  revalidatePath(`/${slug}`, 'layout');
  return { ok: true };
}

const ALL_SECTIONS: PortalSection[] = ['sittings', 'members', 'protocols', 'petitions'];

/** What the public portal shows (migration 059). Empty = no portal. */
export async function updatePortal(slug: string, sections: PortalSection[]): Promise<ActionResult> {
  const ctx = await getOrgContext(slug);
  if (!ctx || ctx.role !== 'admin') return { error: 'Brak uprawnień' };
  const portal = ALL_SECTIONS.filter((s) => sections.includes(s));

  const supabase = await createServerSupabase();
  const { error } = await supabase.from('organizations').update({ portal_sections: portal }).eq('id', ctx.org.id);
  if (error) return { error: error.message };
  await supabase.rpc('log_audit', {
    p_action: 'org.organ_updated', p_target_type: 'org', p_target_id: ctx.org.id, p_metadata: { portal: portal.join(', ') || 'wyłączony' },
  });
  revalidatePath(`/${slug}`, 'layout');
  return { ok: true };
}

const VALID_ROLES: Role[] = ['admin', 'chair', 'member', 'auditor', 'secretary', 'election_committee'];

type ActionResult = { ok?: true; error?: string };

/** Returns true if mandateId is currently the only active admin in the term. */
async function isLastAdmin(
  supabase: Awaited<ReturnType<typeof createServerSupabase>>,
  termId: string,
  mandateId: string
): Promise<boolean> {
  const { data: target } = await supabase
    .from('mandates').select('role').eq('id', mandateId).maybeSingle();
  if (target?.role !== 'admin') return false;
  const { count } = await supabase
    .from('mandates')
    .select('id', { count: 'exact', head: true })
    .eq('term_id', termId)
    .eq('role', 'admin')
    .eq('is_active', true);
  return (count ?? 0) <= 1;
}

export async function inviteMember(slug: string, email: string, role: Role, fullName: string): Promise<ActionResult> {
  const ctx = await getOrgContext(slug);
  if (!ctx || ctx.role !== 'admin') return { error: 'Brak uprawnień' };

  const normalized = email.trim().toLowerCase();
  if (!normalized.includes('@')) return { error: 'Niepoprawny email' };
  if (!VALID_ROLES.includes(role)) return { error: 'Niepoprawna rola' };

  const supabase = await createServerSupabase();
  // accepted_at reset → re-inviting someone (e.g. after deactivation) grants access again.
  const { error } = await supabase
    .from('invitations')
    .upsert(
      { term_id: ctx.termId, email: normalized, role, full_name: fullName.trim() || null, accepted_at: null },
      { onConflict: 'term_id,email' }
    );
  if (error) return { error: error.message };

  revalidatePath(`/${slug}/admin`);
  return { ok: true };
}

const EMAIL_RE = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;

/** Invite many at once (pasted list). Rows are validated again server-side. */
export async function bulkInvite(
  slug: string,
  rows: { email: string; fullName: string }[],
  role: Role
): Promise<ActionResult & { count?: number }> {
  const ctx = await getOrgContext(slug);
  if (!ctx || ctx.role !== 'admin') return { error: 'Brak uprawnień' };
  if (!VALID_ROLES.includes(role)) return { error: 'Niepoprawna rola' };

  const seen = new Set<string>();
  const clean = rows
    .map((r) => ({ email: r.email.trim().toLowerCase(), full_name: r.fullName.trim() || null }))
    .filter((r) => EMAIL_RE.test(r.email) && !seen.has(r.email) && seen.add(r.email));
  if (!clean.length) return { error: 'Brak poprawnych adresów email' };
  if (clean.length > 200) return { error: 'Maksymalnie 200 osób naraz' };

  const supabase = await createServerSupabase();
  const { error } = await supabase.from('invitations').upsert(
    clean.map((r) => ({ term_id: ctx.termId, role, accepted_at: null, ...r })),
    { onConflict: 'term_id,email' }
  );
  if (error) return { error: error.message };

  revalidatePath(`/${slug}/admin`);
  return { ok: true, count: clean.length };
}

export type IssuedPassword = { email: string; fullName: string | null; password: string };

/**
 * Sets a one-time password for a member/invitee of THIS org (creating the auth
 * account if they never signed in). They must change it on first login.
 * Refused for people holding mandates in another org — otherwise one org's
 * admin could take over an account that matters elsewhere.
 */
export async function issueTempPassword(slug: string, email: string): Promise<ActionResult & { issued?: IssuedPassword }> {
  const ctx = await getOrgContext(slug);
  if (!ctx || ctx.role !== 'admin') return { error: 'Brak uprawnień' };
  const res = await issueOne(ctx, email);
  if ('error' in res) return { error: res.error };
  revalidatePath(`/${slug}/admin`);
  return { ok: true, issued: res };
}

/** Passwords for everyone still pending in this term (handout before a sitting). */
export async function issueTempPasswordsForPending(slug: string): Promise<ActionResult & { issued?: IssuedPassword[]; failed?: { email: string; error: string }[] }> {
  const ctx = await getOrgContext(slug);
  if (!ctx || ctx.role !== 'admin') return { error: 'Brak uprawnień' };

  const supabase = await createServerSupabase();
  const { data: pending } = await supabase
    .from('invitations').select('email').eq('term_id', ctx.termId).is('accepted_at', null);

  const issued: IssuedPassword[] = [];
  const failed: { email: string; error: string }[] = [];
  for (const p of pending ?? []) {
    const r = await issueOne(ctx, p.email);
    if ('error' in r) failed.push({ email: p.email, error: r.error });
    else issued.push(r);
  }
  revalidatePath(`/${slug}/admin`);
  return { ok: true, issued, failed };
}

async function issueOne(
  ctx: NonNullable<Awaited<ReturnType<typeof getOrgContext>>>,
  rawEmail: string
): Promise<IssuedPassword | { error: string }> {
  const admin = createAdminSupabase();
  if (!admin) return { error: 'Hasła wymagają SUPABASE_SERVICE_ROLE_KEY na serwerze (Vercel → Environment Variables).' };

  const email = rawEmail.trim().toLowerCase();
  const supabase = await createServerSupabase();
  const { data: { user: me } } = await supabase.auth.getUser();
  if (me?.email?.toLowerCase() === email) return { error: 'Swoje hasło zmienisz w Profilu.' };

  // 1) The email must belong to THIS org's term: a pending invitation or a member.
  const { data: invite } = await supabase
    .from('invitations').select('full_name').eq('term_id', ctx.termId).eq('email', email).maybeSingle();
  const { data: profile } = await admin
    .from('profiles').select('id, full_name').eq('email', email).maybeSingle();

  let isMember = false;
  if (profile) {
    const { data: m } = await admin
      .from('mandates').select('id').eq('term_id', ctx.termId).eq('profile_id', profile.id).eq('is_active', true).maybeSingle();
    isMember = !!m;
  }
  if (!invite && !isMember) return { error: 'Ten adres nie jest zaproszony do tego organu.' };

  const password = generateTempPassword();
  const fullName = profile?.full_name ?? invite?.full_name ?? null;

  if (profile) {
    // 2) The account must matter only in this org: a password lets the admin sign
    // in AS that person. Refused for platform superadmins, for mandates in another
    // org and for a guest on another org's committee (as in scrutiny-actions.ts).
    const [superadmin, mandates, committees] = await Promise.all([
      admin.from('platform_admins').select('profile_id').eq('profile_id', profile.id).limit(1),
      admin.from('mandates')
        .select('id, terms!inner(organs!inner(org_id))')
        .eq('profile_id', profile.id).eq('is_active', true)
        .neq('terms.organs.org_id', ctx.org.id).limit(1),
      admin.from('session_scrutineers')
        .select('id, sessions!inner(status, organs!inner(org_id))')
        .eq('profile_id', profile.id).in('sessions.status', ['draft', 'scheduled', 'in_progress'])
        .neq('sessions.organs.org_id', ctx.org.id).limit(1),
    ]);
    // A failed check must not read as "nothing found".
    if (superadmin.error || mandates.error || committees.error) {
      return { error: 'Nie udało się sprawdzić uprawnień tej osoby. Spróbuj ponownie.' };
    }
    if (superadmin.data.length) return { error: 'To konto administratora platformy, hasło może zmienić tylko ta osoba.' };
    if (committees.data.length) return { error: 'Ta osoba jest teraz w komisji innej organizacji. Spróbuj po tamtym posiedzeniu.' };
    if (mandates.data.length) return { error: 'Ta osoba ma mandat także w innej organizacji, hasło może zmienić tylko ona sama.' };

    const { data: existing } = await admin.auth.admin.getUserById(profile.id);
    const { error } = await admin.auth.admin.updateUserById(profile.id, {
      password,
      email_confirm: true,
      user_metadata: { ...(existing.user?.user_metadata ?? {}), must_change_password: true },
    });
    if (error) return { error: error.message };
  } else {
    // Never signed in → create the account; the signup trigger turns the
    // invitation into a mandate (migrations 002/012).
    const { error } = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { full_name: fullName ?? undefined, must_change_password: true },
    });
    if (error) return { error: error.message };
  }

  await supabase.rpc('log_audit', {
    p_action: 'member.password_issued',
    p_target_type: 'member',
    p_target_id: profile?.id ?? ctx.mandateId,
    p_metadata: { email, org_id: ctx.org.id },
  });

  return { email, fullName, password };
}

export async function changeMandateRole(slug: string, mandateId: string, role: Role): Promise<ActionResult> {
  const ctx = await getOrgContext(slug);
  if (!ctx || ctx.role !== 'admin') return { error: 'Brak uprawnień' };
  if (!VALID_ROLES.includes(role)) return { error: 'Niepoprawna rola' };
  if (mandateId === ctx.mandateId && role !== 'admin') {
    return { error: 'Nie możesz odebrać sobie roli admina' };
  }

  const supabase = await createServerSupabase();
  if (role !== 'admin' && (await isLastAdmin(supabase, ctx.termId, mandateId))) {
    return { error: 'Nie można zdjąć roli ostatniego administratora' };
  }
  const { error } = await supabase.from('mandates').update({ role }).eq('id', mandateId);
  if (error) return { error: error.message };

  revalidatePath(`/${slug}/admin`);
  return { ok: true };
}

export async function deactivateMandate(slug: string, mandateId: string): Promise<ActionResult> {
  const ctx = await getOrgContext(slug);
  if (!ctx || ctx.role !== 'admin') return { error: 'Brak uprawnień' };
  if (mandateId === ctx.mandateId) return { error: 'Nie możesz deaktywować własnego mandatu' };

  const supabase = await createServerSupabase();
  if (await isLastAdmin(supabase, ctx.termId, mandateId)) {
    return { error: 'Nie można deaktywować ostatniego administratora' };
  }
  const { error } = await supabase
    .from('mandates')
    .update({ is_active: false, revoked_at: new Date().toISOString() })
    .eq('id', mandateId);
  if (error) return { error: error.message };

  revalidatePath(`/${slug}/admin`);
  return { ok: true };
}

export async function cancelInvitation(slug: string, invitationId: string): Promise<ActionResult> {
  const ctx = await getOrgContext(slug);
  if (!ctx || ctx.role !== 'admin') return { error: 'Brak uprawnień' };

  const supabase = await createServerSupabase();
  const { error } = await supabase.from('invitations').delete().eq('id', invitationId);
  if (error) return { error: error.message };

  revalidatePath(`/${slug}/admin`);
  return { ok: true };
}

const TERM_ERRORS: Record<string, string> = {
  term_not_active: 'Kadencja została już zmieniona. Odśwież stronę.',
  label_required: 'Podaj oznaczenie kadencji.',
  label_taken: 'Taka kadencja już była. Sygnatury uchwał by się powtórzyły, wpisz inne oznaczenie.',
  bad_dates: 'Sprawdź daty: nowa kadencja musi zacząć się później niż obecna i skończyć po swoim początku.',
  bad_seats: 'Liczba miejsc: 1-500.',
  sitting_under_way: 'Trwa posiedzenie albo głosowanie obiegowe. Najpierw je zakończ.',
  bad_mandate: 'Lista osób się zmieniła. Odśwież stronę.',
  keep_yourself: 'Ty też musisz przejść do nowej kadencji, inaczej nikt nie doda nowych osób.',
  not_authorized: 'Brak uprawnień',
};

/** Ends the running term and opens the next one; all of it happens in start_term() (migration 065). */
export async function startTerm(
  slug: string,
  f: { termId: string; label: string; starts: string; ends: string; seats: number; mandateIds: string[] }
): Promise<ActionResult> {
  const ctx = await getOrgContext(slug);
  if (!ctx || ctx.role !== 'admin') return { error: 'Brak uprawnień' };
  if (f.termId !== ctx.termId) return { error: TERM_ERRORS.term_not_active };
  const supabase = await createServerSupabase();
  const { error } = await supabase.rpc('start_term', {
    p_term_id: f.termId, p_label: f.label, p_starts: f.starts, p_ends: f.ends, p_seats: f.seats, p_mandate_ids: f.mandateIds,
  });
  if (error) {
    const known = Object.keys(TERM_ERRORS).find((k) => error.message.includes(k));
    if (!known) console.error('start_term:', error);
    return { error: known ? TERM_ERRORS[known] : 'Nie udało się zmienić kadencji. Nic się nie zmieniło, spróbuj ponownie.' };
  }
  revalidatePath(`/${slug}`, 'layout');
  return { ok: true };
}

export interface OrganTermFields {
  organName: string;
  organShort: string;
  totalSeats: number;
  termLabel: string;
  termStarts: string; // YYYY-MM-DD
  termEnds: string;
}

/**
 * Organ (name, short name, seats) + active term (label used in resolution
 * signatures, dates). No RLS write policies exist for organs/terms, so this
 * runs with the service role after the admin check.
 */
export async function updateOrganTerm(slug: string, f: OrganTermFields): Promise<ActionResult> {
  const ctx = await getOrgContext(slug);
  if (!ctx || ctx.role !== 'admin') return { error: 'Brak uprawnień' };
  const admin = createAdminSupabase();
  if (!admin) return { error: 'Brak SUPABASE_SERVICE_ROLE_KEY na serwerze.' };

  if (!f.organName.trim() || !f.organShort.trim()) return { error: 'Podaj nazwę i skrót organu.' };
  if (!Number.isInteger(f.totalSeats) || f.totalSeats < 1 || f.totalSeats > 500) return { error: 'Liczba miejsc: 1-500.' };
  if (!f.termLabel.trim()) return { error: 'Podaj oznaczenie kadencji.' };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f.termStarts) || !/^\d{4}-\d{2}-\d{2}$/.test(f.termEnds) || f.termEnds < f.termStarts) {
    return { error: 'Sprawdź daty kadencji.' };
  }

  const { error: e1 } = await admin.from('organs')
    .update({ name: f.organName.trim(), short_name: f.organShort.trim(), total_seats: f.totalSeats })
    .eq('id', ctx.organId).eq('org_id', ctx.org.id);
  if (e1) return { error: e1.message };
  const { error: e2 } = await admin.from('terms')
    .update({ label: f.termLabel.trim(), starts_at: f.termStarts, ends_at: f.termEnds })
    .eq('id', ctx.termId).eq('organ_id', ctx.organId);
  if (e2) return { error: e2.message };

  await (await createServerSupabase()).rpc('log_audit', {
    p_action: 'org.organ_updated', p_target_type: 'org', p_target_id: ctx.org.id,
    p_metadata: { term: f.termLabel.trim(), seats: f.totalSeats },
  });
  revalidatePath(`/${slug}`, 'layout');
  return { ok: true };
}
