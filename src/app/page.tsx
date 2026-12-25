import { redirect } from 'next/navigation';
import { getMyOrgs } from '@/lib/org';
import { createServerSupabase } from '@/lib/supabase/server';
import { redirectIfMfaOwed } from '@/lib/mfa';

export default async function Home({ searchParams }: { searchParams: Promise<{ nowe?: string }> }) {
  const supabase = await createServerSupabase();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect('/login');
  // With 2FA on, /ustaw-haslo asks for the code first.
  if (user.user_metadata?.must_change_password) redirect('/ustaw-haslo');

  // Turn any pending invitations for this email into mandates (also for
  // accounts that existed before the invite — migration 015).
  await supabase.rpc('accept_my_invitations');

  const orgs = await getMyOrgs();
  if (orgs.length === 0) {
    await redirectIfMfaOwed();
    // A Komisja Skrutacyjna guest (no mandate) goes straight to the committee panel.
    const { data: scrutiny } = await supabase.rpc('my_scrutiny_sessions');
    const s = (scrutiny as { session_id: string; org_slug: string }[] | null)?.[0];
    if (s) redirect(`/${s.org_slug}/komisja/${s.session_id}`);
    // Signed in but no active mandate anywhere → explain instead of bouncing to /login
    // (which the proxy would bounce straight back here: redirect loop).
    redirect('/brak-dostepu');
  }
  // Just chose the first password of their own: show around once.
  const first = (await searchParams).nowe === '1' && !user.user_metadata?.intro_done;
  redirect(`/${orgs[0].slug}/${first ? 'start' : 'sessions'}`);
}
