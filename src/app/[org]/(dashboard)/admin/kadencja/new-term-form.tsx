'use client';

import { useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { clsx } from 'clsx';
import { Check } from 'lucide-react';
import type { Role } from '@/types/database';
import { ROLE_LABEL } from '@/lib/roles';
import { plInputs } from '@/lib/dates';
import { startTerm } from '../actions';

export type TermPerson = { id: string; name: string; role: Role };

const field = 'h-12 w-full rounded-xl border border-zinc-700 bg-zinc-800/80 px-4 text-[16px] text-zinc-100 placeholder-zinc-600 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/30';
const label = 'mb-2 block px-1 text-[13px] font-medium text-zinc-400';
const heading = 'mb-2.5 text-[13px] font-medium uppercase tracking-wide text-zinc-500';

const plDay = (d: string) => d.split('-').reverse().join('.');
/** Calendar arithmetic on YYYY-MM-DD, free of time zones. */
function shift(day: string, years: number, days: number) {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y + years, m - 1, d + days)).toISOString().slice(0, 10);
}
/** "2026-2027" -> "2027-2028"; anything else is left for the admin. */
function nextLabel(current: string) {
  const m = /^(\d{4})([-/])(\d{4})$/.exec(current.trim());
  return m ? `${Number(m[1]) + 1}${m[2]}${Number(m[3]) + 1}` : '';
}

export function NewTermForm({ slug, termId, myMandateId, current, seats, people, live, counts }: {
  slug: string; termId: string; myMandateId: string;
  current: { label: string; starts_at: string; ends_at: string };
  seats: number; people: TermPerson[]; live: string[];
  counts: { coming: number; tasks: number; polls: number; pending: number; proposals: number };
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [f, setF] = useState({
    label: nextLabel(current.label), starts: shift(current.ends_at, 0, 1), ends: shift(current.ends_at, 1, 0), seats: String(seats),
  });
  // Those who run the app usually stay; the council is elected anew.
  const [keep, setKeep] = useState(() => new Set(people.filter((p) => p.role === 'admin' || p.id === myMandateId).map((p) => p.id)));
  const set = (k: keyof typeof f, v: string) => { setF((cur) => ({ ...cur, [k]: v })); setError(null); };
  const toggle = (id: string) => setKeep((cur) => { const next = new Set(cur); if (!next.delete(id)) next.add(id); return next; });
  const all = keep.size === people.length;
  const early = plInputs(new Date()).date <= current.ends_at;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (isPending) return;
    if (!confirm(`Zakończyć kadencję ${current.label} i zacząć ${f.label.trim()}? Przechodzi ${keep.size} z ${people.length} osób, reszta od razu traci dostęp. Tego nie da się cofnąć w aplikacji.`)) return;
    setError(null);
    startTransition(async () => {
      const res = await startTerm(slug, { termId, label: f.label, starts: f.starts, ends: f.ends, seats: Number(f.seats), mandateIds: [...keep] });
      if (res.error) { setError(res.error); return; }
      router.replace(`/${slug}/admin`);
      router.refresh();
    });
  };

  if (live.length) {
    return (
      <div className="mt-6 rounded-2xl border border-amber-800/60 bg-amber-950/20 px-4 py-3.5 text-[15px] text-amber-200">
        <p className="font-medium">Najpierw zakończ to, co trwa:</p>
        <ul className="mt-1 list-inside list-disc text-[14px] [overflow-wrap:anywhere]">{live.map((t, i) => <li key={i}>{t}</li>)}</ul>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="mt-1 space-y-8">
      <p className="text-sm text-zinc-500">Teraz trwa {current.label}, do {plDay(current.ends_at)}.</p>
      {early && (
        <p className="rounded-2xl border border-amber-800/60 bg-amber-950/20 px-4 py-3 text-[14px] text-amber-200">
          Obecna kadencja jeszcze trwa. Zmiana działa od razu po zatwierdzeniu, a nie od wpisanej daty.
        </p>
      )}

      <section>
        <h2 className={heading}>Kadencja</h2>
        <div className="space-y-5 rounded-2xl border border-zinc-800 bg-zinc-900/50 p-4 sm:p-5">
          <div>
            <label htmlFor="n-label" className={label}>Oznaczenie</label>
            <input id="n-label" required maxLength={40} value={f.label} onChange={(e) => set('label', e.target.value)} placeholder="np. 2027-2028" autoComplete="off" className={field} />
            <p className="mt-1.5 px-1 text-[13px] text-zinc-500">Trafia do sygnatur uchwał. Numeracja zacznie się od 1.</p>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="n-start" className={label}>Od</label>
              <input id="n-start" type="date" required value={f.starts} onChange={(e) => set('starts', e.target.value)} className={field} />
            </div>
            <div>
              <label htmlFor="n-end" className={label}>Do</label>
              <input id="n-end" type="date" required value={f.ends} onChange={(e) => set('ends', e.target.value)} className={field} />
            </div>
          </div>
          <div>
            <label htmlFor="n-seats" className={label}>Liczba miejsc w składzie</label>
            <input id="n-seats" type="number" inputMode="numeric" required min={1} max={500} value={f.seats} onChange={(e) => set('seats', e.target.value)} className={field} />
            <p className="mt-1.5 px-1 text-[13px] text-zinc-500">Od tego liczy się kworum. Stare posiedzenia zachowają swoje.</p>
          </div>
        </div>
      </section>

      <section>
        <div className="flex items-end justify-between gap-3">
          <h2 className={heading}>Kto przechodzi ({keep.size} z {people.length})</h2>
          <button type="button" onClick={() => setKeep(new Set(all ? people.filter((p) => p.id === myMandateId).map((p) => p.id) : people.map((p) => p.id)))}
            className="press mb-1 h-9 rounded-xl px-2 text-[14px] text-indigo-300">{all ? 'Odznacz wszystkich' : 'Zaznacz wszystkich'}</button>
        </div>
        <ul className="overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-900/50">
          {people.map((p, i) => {
            const on = keep.has(p.id);
            const me = p.id === myMandateId;
            return (
              <li key={p.id} className={clsx(i > 0 && 'border-t border-zinc-800/80')}>
                <button type="button" role="checkbox" aria-checked={on} disabled={me} onClick={() => toggle(p.id)}
                  className="press flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-zinc-800/30">
                  <span className={clsx('flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border',
                    on ? 'border-indigo-500 bg-indigo-600 text-white' : 'border-zinc-600')}>{on && <Check className="h-4 w-4" />}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[15px] text-zinc-100">{p.name}{me && ' (Ty)'}</span>
                    <span className="block text-[13px] text-zinc-500">{ROLE_LABEL[p.role]}</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
        <p className="mt-2 px-1 text-[13px] text-zinc-500">Role zostają te same, zmienisz je potem w Dostępie. Tam też dodasz nowe osoby.</p>
      </section>

      <section>
        <h2 className={heading}>Co się stanie</h2>
        <ul className="list-outside list-disc space-y-1.5 rounded-2xl border border-zinc-800 bg-zinc-900/50 py-4 pl-8 pr-4 text-[14px] leading-relaxed text-zinc-300">
          <li>Niezaznaczone osoby od razu stracą dostęp.</li>
          <li>Przedtem możesz pobrać <Link href={`/${slug}/summary`} className="text-indigo-300 underline underline-offset-2">teczkę kadencji</Link> dla archiwum.</li>
          <li>Uchwały, protokoły i frekwencja zostaną do wglądu. Zaległe protokoły dokończy nowe prezydium.</li>
          {counts.coming > 0 && <li>Zaplanowane posiedzenia ({counts.coming}) przejdą dalej, a odpowiedzi „Będę / Nie będę” się wyzerują.</li>}
          {counts.tasks > 0 && <li>Niezałatwione sprawy ({counts.tasks}) przejdą dalej. Te po osobach, które odchodzą, zostaną bez przypisania.</li>}
          {counts.polls > 0 && <li>Otwarte ankiety ({counts.polls}) się zamkną.</li>}
          {counts.proposals > 0 && <li>Projekty uchwał spoza porządku obrad ({counts.proposals}) przepadną. Będą tylko w teczce, jeśli ją teraz pobierzesz.</li>}
          {counts.pending > 0 && <li>Nieprzyjęte zaproszenia ({counts.pending}) przepadną.</li>}
        </ul>
      </section>

      <div>
        {error && <p role="alert" className="mb-3 px-1 text-sm text-red-400">{error}</p>}
        <button type="submit" disabled={isPending || !f.label.trim()}
          className="press h-12 w-full rounded-xl bg-indigo-600 text-[15px] font-semibold text-white hover:bg-indigo-500 disabled:opacity-50">
          {isPending ? 'Zmieniam kadencję…' : `Zacznij kadencję ${f.label.trim()}`}
        </button>
      </div>
    </form>
  );
}
