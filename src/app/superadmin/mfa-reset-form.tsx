'use client';

import { useState, useTransition } from 'react';
import { resetMfa } from './actions';

/** For someone who lost the phone with their codes. */
export function MfaResetForm() {
  const [isPending, startTransition] = useTransition();
  const [email, setEmail] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!confirm(`Zresetować logowanie dwuetapowe dla ${email.trim()}? Upewnij się, że prosi o to ta osoba.`)) return;
    setMsg(null);
    startTransition(async () => {
      const res = await resetMfa(email);
      setMsg(res.error ? { ok: false, text: res.error } : { ok: true, text: 'Zresetowano. Ta osoba loguje się teraz samym hasłem i może ustawić kody od nowa.' });
      if (res.ok) setEmail('');
    });
  };

  return (
    <form onSubmit={submit} className="space-y-3 rounded-2xl border border-zinc-800 bg-zinc-900/50 p-4 sm:p-5">
      <label htmlFor="mfa-email" className="block px-1 text-[13px] font-medium text-zinc-400">Email osoby, która straciła dostęp do kodów</label>
      <input id="mfa-email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)}
        className="h-12 w-full rounded-xl border border-zinc-700 bg-zinc-800/80 px-4 text-[16px] text-zinc-100 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/30" />
      <button type="submit" disabled={isPending || !email.trim()}
        className="press h-11 rounded-xl border border-zinc-700 px-4 text-[14px] font-medium text-zinc-200 hover:border-zinc-500 disabled:opacity-50">
        {isPending ? 'Resetuję…' : 'Zresetuj'}
      </button>
      {msg && <p role="status" className={msg.ok ? 'text-sm text-emerald-400' : 'text-sm text-red-400'}>{msg.text}</p>}
    </form>
  );
}
