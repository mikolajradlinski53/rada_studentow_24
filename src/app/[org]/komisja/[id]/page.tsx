import { redirect } from 'next/navigation';
import { getAuthUser } from '@/lib/org';
import { createServerSupabase } from '@/lib/supabase/server';
import { redirectIfMfaOwed } from '@/lib/mfa';
import { ScrutinyPanel } from './scrutiny-panel';
import { SignOutButton } from './sign-out-button';

export const metadata = { title: 'Komisja Skrutacyjna · RadaStudentów24' };

// Komisja Skrutacyjna panel. Outside the (dashboard) group: a guest member has
// no mandate in the org, only this sitting's committee seat (migration 044).
export default async function ScrutinyPage({ params }: { params: Promise<{ org: string; id: string }> }) {
  const { id } = await params;
  const user = await getAuthUser();
  if (!user) redirect('/login');

  const supabase = await createServerSupabase();
  const { data: allowed } = await supabase.rpc('user_is_session_auditor', { p_session_id: id });
  if (allowed !== true) {
    await redirectIfMfaOwed();
    return (
      <div className="pt-safe pb-safe flex min-h-dvh items-center justify-center bg-zinc-950 px-5">
        <div className="w-full max-w-sm text-center">
          <h1 className="text-xl font-semibold tracking-tight text-zinc-50">Brak dostępu do komisji</h1>
          <p className="mt-2 text-[15px] leading-relaxed text-zinc-400">
            Nie jesteś w Komisji Skrutacyjnej tego posiedzenia albo posiedzenie już się zakończyło.
          </p>
          <p className="mt-1 break-all text-[14px] text-zinc-500">{user.email}</p>
          <div className="mt-8"><SignOutButton /></div>
        </div>
      </div>
    );
  }

  return <ScrutinyPanel sessionId={id} email={user.email ?? ''} />;
}
