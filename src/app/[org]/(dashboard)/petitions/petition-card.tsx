'use client';

import { useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { decidePetition, putOnAgenda } from './actions';

export type Petition = {
  id: string; title: string; body: string; contact: string | null; status: 'new' | 'published' | 'answered' | 'rejected';
  answer: string | null; created_at: string; session: { id: string; title: string; status: string } | null;
};
export type Upcoming = { id: string; title: string };

const secondary = 'press h-10 rounded-xl border border-zinc-700 px-3.5 text-[14px] font-medium text-zinc-200 hover:border-zinc-500 disabled:opacity-50';
const primary = 'press h-10 rounded-xl bg-indigo-600 px-4 text-[14px] font-semibold text-white hover:bg-indigo-500 disabled:opacity-50';
const field = 'w-full rounded-xl border border-zinc-700 bg-zinc-800/80 px-3 text-[16px] text-zinc-100 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/30';

export function PetitionCard({ org, petition: p, supports, sittings }: { org: string; petition: Petition; supports: number | null; sittings: Upcoming[] }) {
  const router = useRouter();
  const off = p.session?.status === 'cancelled';
  const [isPending, startTransition] = useTransition();
  const [open, setOpen] = useState<'answer' | 'agenda' | null>(null);
  const [answer, setAnswer] = useState(p.answer ?? '');
  const [sitting, setSitting] = useState(sittings[0]?.id ?? '');
  const [error, setError] = useState<string | null>(null);

  const run = (action: () => Promise<{ error?: string }>) => {
    setError(null);
    startTransition(async () => {
      const res = await action();
      if (res.error) setError(res.error); else setOpen(null);
      router.refresh();
    });
  };
  const reject = () => {
    if (confirm(p.status === 'published' ? 'Zdjąć petycję ze strony? Tej decyzji nie można cofnąć.' : 'Odrzucić petycję? Nie pojawi się na stronie. Tej decyzji nie można cofnąć.')) run(() => decidePetition(org, p.id, 'rejected'));
  };

  return (
    <article aria-label={p.title} className="rounded-2xl border border-zinc-800 bg-zinc-900/50 p-4 sm:p-5">
      <h3 className="text-[16px] font-semibold text-zinc-100 [overflow-wrap:anywhere]">{p.title}</h3>
      {supports !== null && <p className="mt-0.5 text-[13px] tabular-nums text-zinc-500">Poparcie: {supports}</p>}
      <p className="mt-2 whitespace-pre-wrap text-[15px] leading-relaxed text-zinc-300 [overflow-wrap:anywhere]">{p.body}</p>
      {p.contact && <p className="mt-3 text-[13px] text-zinc-400 [overflow-wrap:anywhere]">Kontakt (tylko dla prezydium): {p.contact}</p>}
      {p.session && (
        <Link href={`/${org}/sessions/${p.session.id}`} className="press mt-3 inline-block text-[14px] text-indigo-300">{off ? 'Odwołane posiedzenie' : 'W porządku obrad'}: {p.session.title}</Link>
      )}
      {p.answer && open !== 'answer' && (
        <p className="mt-3 whitespace-pre-wrap rounded-xl bg-emerald-950/20 p-3 text-[14px] leading-relaxed text-zinc-200 ring-1 ring-emerald-800/50 [overflow-wrap:anywhere]">{p.answer}</p>
      )}

      {open === 'answer' && (
        <div className="mt-4 space-y-2.5">
          <label htmlFor={`a-${p.id}`} className="block px-1 text-[13px] font-medium text-zinc-400">Odpowiedź rady (zobaczy ją każdy)</label>
          <textarea id={`a-${p.id}`} rows={5} maxLength={5000} value={answer} onChange={(e) => setAnswer(e.target.value)} className={`${field} py-2.5 leading-relaxed`} />
          <button className={primary} disabled={isPending || !answer.trim()} onClick={() => run(() => decidePetition(org, p.id, 'answered', answer))}>Opublikuj odpowiedź</button>
        </div>
      )}
      {open === 'agenda' && (
        <div className="mt-4 space-y-2.5">
          <label htmlFor={`s-${p.id}`} className="block px-1 text-[13px] font-medium text-zinc-400">Posiedzenie</label>
          {sittings.length ? (
            <>
              <select id={`s-${p.id}`} value={sitting} onChange={(e) => setSitting(e.target.value)} className={`${field} h-11`}>
                {sittings.map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}
              </select>
              <button className={primary} disabled={isPending} onClick={() => run(() => putOnAgenda(org, p.id, sitting))}>Dodaj punkt</button>
            </>
          ) : <p className="px-1 text-[14px] text-zinc-400">Nie ma zaplanowanego posiedzenia.</p>}
        </div>
      )}
      {error && <p role="alert" className="mt-3 text-sm text-red-400">{error}</p>}

      {p.status !== 'rejected' && (
        <div className="mt-4 flex flex-wrap gap-2">
          {p.status === 'new' && <button className={primary} disabled={isPending} onClick={() => run(() => decidePetition(org, p.id, 'published'))}>Opublikuj</button>}
          {p.status === 'published' && (!p.session || off) && <button className={secondary} disabled={isPending} onClick={() => setOpen(open === 'agenda' ? null : 'agenda')}>Do porządku obrad</button>}
          {p.status !== 'new' && <button className={secondary} disabled={isPending} onClick={() => setOpen(open === 'answer' ? null : 'answer')}>{p.answer ? 'Popraw odpowiedź' : 'Odpowiedz'}</button>}
          {p.status !== 'answered' && <button className={secondary} disabled={isPending} onClick={reject}>{p.status === 'new' ? 'Odrzuć' : 'Zdejmij ze strony'}</button>}
        </div>
      )}
    </article>
  );
}
