'use client';

import { Suspense, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { ShieldCheck } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { safeNext } from '@/lib/safe-next';

export default function EntryPage() {
  return (
    <Suspense>
      <Entry />
    </Suspense>
  );
}

/**
 * One-time sign-in link for a Komisja Skrutacyjna guest (scrutiny-actions.ts).
 * Signs in only on a tap: mail scanners open links on their own, and a GET that
 * signed in right away would burn the one-time token before the person does.
 */
function Entry() {
  const params = useSearchParams();
  const token = params.get('t') ?? '';
  const next = safeNext(params.get('next'));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(token ? null : 'Link jest niepełny. Poproś prowadzącego o nowy.');

  const enter = async () => {
    setBusy(true); setError(null);
    const { error } = await createClient().auth.verifyOtp({ token_hash: token, type: 'email' });
    if (error) {
      setBusy(false);
      setError('Link wygasł albo był już użyty. Poproś prowadzącego o nowy.');
      return;
    }
    window.location.replace(next);
  };

  return (
    <div className="pt-safe pb-safe flex min-h-dvh items-center justify-center bg-zinc-950 px-5">
      <div className="w-full max-w-sm text-center">
        <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-[18px] bg-amber-500/15 text-amber-300">
          <ShieldCheck className="h-8 w-8" />
        </div>
        <h1 className="mt-6 text-xl font-semibold tracking-tight text-zinc-50">Komisja Skrutacyjna</h1>
        <p className="mt-2 text-[15px] leading-relaxed text-zinc-400">
          Wejście do panelu komisji na tym posiedzeniu. Link działa jeden raz, otwórz go na urządzeniu, którego użyjesz na sali.
        </p>
        {error && <p role="alert" className="mt-5 text-[14px] text-red-400">{error}</p>}
        {token && (
          <button onClick={enter} disabled={busy}
            className="press mt-8 h-12 w-full rounded-xl bg-amber-600 text-[15px] font-semibold text-white hover:bg-amber-500 disabled:opacity-60">
            {busy ? 'Wchodzenie…' : 'Wejdź'}
          </button>
        )}
      </div>
    </div>
  );
}
