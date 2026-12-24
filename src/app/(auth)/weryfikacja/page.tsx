import { redirect } from 'next/navigation';
import { ShieldCheck } from 'lucide-react';
import { getAuthUser } from '@/lib/org';
import { getMfaStatus } from '@/lib/mfa';
import { createServerSupabase } from '@/lib/supabase/server';
import { MfaEnroll, MfaVerify } from '@/components/auth/mfa';
import { LogoutButton } from '@/components/ui/sidebar';

export const metadata = { title: 'Logowanie dwuetapowe · RadaStudentów24' };

/** Second sign-in step, or first-time setup for roles that must use 2FA. */
export default async function MfaPage() {
  const user = await getAuthUser();
  if (!user) redirect('/login');
  const status = await getMfaStatus();
  if (status === 'ok') redirect('/');
  // Own password first. With 2FA already on, Supabase wants the code before a password change.
  if (status === 'enroll' && user.user_metadata?.must_change_password) redirect('/ustaw-haslo');

  const factorId = user.factors?.find((f) => f.factor_type === 'totp' && f.status === 'verified')?.id;
  const hasBackup = status === 'verify' && (await (await createServerSupabase()).rpc('has_mfa_backup_code')).data === true;

  return (
    <div className="pt-safe pb-safe flex min-h-dvh items-center justify-center bg-zinc-950 px-5 py-10">
      <div className="w-full max-w-sm">
        <div className="mb-8 text-center">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-indigo-600/15 text-indigo-300 ring-1 ring-indigo-500/30">
            <ShieldCheck className="h-6 w-6" />
          </div>
          <h1 className="mt-5 text-xl font-semibold tracking-tight text-zinc-50">
            {status === 'verify' ? 'Wpisz kod z aplikacji' : 'Włącz logowanie dwuetapowe'}
          </h1>
          <p className="mt-2 text-[15px] leading-relaxed text-zinc-400">
            {status === 'verify'
              ? 'Otwórz aplikację z kodami i przepisz 6 cyfr dla RadaStudentów24.'
              : 'Administratorzy i Komisja Rewizyjna potwierdzają logowanie kodem z telefonu. Ustawiasz to raz.'}
          </p>
          <p className="mt-2 break-all text-[13px] text-zinc-500">{user.email}</p>
        </div>
        {status === 'verify' && factorId ? <MfaVerify factorId={factorId} hasBackup={hasBackup} /> : <MfaEnroll />}
        {status === 'verify' && (
          <p className="mt-5 text-center text-[13px] leading-relaxed text-zinc-500">
            {hasBackup ? 'Nie masz też kodu zapasowego?' : 'Nie masz dostępu do kodów?'} Administrator platformy może zresetować logowanie dwuetapowe.
          </p>
        )}
        <LogoutButton className="press mt-4 h-11 w-full rounded-xl text-[14px] text-zinc-400 hover:text-zinc-200" />
      </div>
    </div>
  );
}
