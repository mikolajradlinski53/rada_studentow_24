'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { CalendarSearch, Plus, X } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { plInputs, plInstant, plLong } from '@/lib/dates';
import { NO_DATE, createPoll } from '@/lib/polls';
import { Sheet } from '@/components/ui/sheet';

type Row = { date: string; time: string };
const EMPTY: Row = { date: '', time: '17:00' };

/** Asks the council which dates suit it. `startOpen`: came here from the new sitting form. */
export function NewDatesButton({ termId, startOpen = false }: { termId: string; startOpen?: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(startOpen);
  const [title, setTitle] = useState('Kiedy następne posiedzenie?');
  const [rows, setRows] = useState<Row[]>([EMPTY, EMPTY, EMPTY]);
  const [until, setUntil] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const set = (i: number, patch: Partial<Row>) => setRows((cur) => cur.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    const dates = [...new Set(rows.filter((r) => r.date && r.time).map((r) => plInstant(r.date, r.time)))].sort();
    if (dates.length < 2) { setError('Podaj co najmniej dwa różne terminy.'); return; }
    if (Date.parse(dates[0]) <= Date.now()) { setError('Jeden z terminów już minął.'); return; }
    const closes = until ? plInstant(until, '23:59') : null;
    if (closes && Date.parse(closes) <= Date.now()) { setError('Termin odpowiedzi już minął.'); return; }
    setBusy(true); setError(null);
    const ok = await createPoll(createClient(), { term_id: termId, title: title.trim(), multi: true, hide_names: false, closes_at: closes },
      [...dates.map((d) => ({ label: plLong(new Date(d)), starts_at: d })), { label: NO_DATE, starts_at: null }]);
    setBusy(false);
    if (!ok) { setError('Nie udało się wysłać pytania. Spróbuj ponownie.'); return; }
    setRows([EMPTY, EMPTY, EMPTY]); setUntil(''); setOpen(false);
    router.refresh();
  };

  const field = 'h-12 w-full min-w-0 rounded-xl border border-zinc-700 bg-zinc-800/80 px-3 text-[16px] text-zinc-100 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/30';
  const label = 'mb-2 block px-1 text-[13px] font-medium text-zinc-400';

  return (
    <>
      <button onClick={() => setOpen(true)}
        className="press flex h-10 shrink-0 items-center gap-1.5 rounded-xl border border-zinc-700 px-3.5 text-sm font-semibold text-zinc-200 hover:border-zinc-500">
        <CalendarSearch className="h-4 w-4" /> Dobierz termin
      </button>
      <Sheet open={open} onClose={() => setOpen(false)} title="Dobierz termin" description="Radni zaznaczą, kiedy mogą. Aplikacja wskaże najlepszy termin.">
        <form onSubmit={create} className="space-y-5">
          <div>
            <label htmlFor="d-title" className={label}>Pytanie</label>
            <input id="d-title" value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={200} className={field} />
          </div>
          <div>
            <div className={label}>Terminy</div>
            <div className="space-y-2">
              {rows.map((r, i) => (
                <div key={i} className="flex items-center gap-2">
                  <input type="date" aria-label={`Data ${i + 1}`} value={r.date} min={plInputs(new Date()).date} onChange={(e) => set(i, { date: e.target.value })} className={field} />
                  <input type="time" aria-label={`Godzina ${i + 1}`} value={r.time} onChange={(e) => set(i, { time: e.target.value })} className={`${field} max-w-28`} />
                  {rows.length > 2 && (
                    <button type="button" onClick={() => setRows((cur) => cur.filter((_, j) => j !== i))} aria-label={`Usuń termin ${i + 1}`}
                      className="press flex h-12 w-9 shrink-0 items-center justify-center rounded-xl text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200">
                      <X className="h-4 w-4" />
                    </button>
                  )}
                </div>
              ))}
            </div>
            {rows.length < 10 && (
              <button type="button" onClick={() => setRows((cur) => [...cur, { date: '', time: cur[cur.length - 1].time }])}
                className="press mt-2 flex h-10 items-center gap-1.5 rounded-xl px-2.5 text-[14px] font-medium text-indigo-300 hover:bg-indigo-950/40">
                <Plus className="h-4 w-4" /> Dodaj termin
              </button>
            )}
          </div>
          <div>
            <label htmlFor="d-until" className={label}>Odpowiedzi do <span className="font-normal text-zinc-600">(opcjonalnie)</span></label>
            <input id="d-until" type="date" value={until} min={plInputs(new Date()).date} onChange={(e) => setUntil(e.target.value)} className={field} />
          </div>
          {error && <p role="alert" className="px-1 text-sm text-red-400">{error}</p>}
          <button type="submit" disabled={busy || !title.trim()}
            className="press h-12 w-full rounded-xl bg-indigo-600 text-[15px] font-semibold text-white hover:bg-indigo-500 disabled:opacity-40">
            {busy ? 'Wysyłanie…' : 'Zapytaj radnych'}
          </button>
        </form>
      </Sheet>
    </>
  );
}
