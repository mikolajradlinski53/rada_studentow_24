'use client';

import { useState } from 'react';
import { clsx } from 'clsx';
import { Sheet } from '@/components/ui/sheet';
import { Segmented } from '@/components/ui/segmented';
import { createClient } from '@/lib/supabase/client';
import type { AgendaItem, BallotChoice } from '@/types/database';

const CHOICES: { value: BallotChoice; label: string; short: string; on: string }[] = [
  { value: 'for', label: 'Za', short: 'Za', on: 'bg-emerald-600 text-white' },
  { value: 'against', label: 'Przeciw', short: 'Przeciw', on: 'bg-red-600 text-white' },
  { value: 'abstain', label: 'Wstrzymało się', short: 'Wstrz.', on: 'bg-zinc-600 text-white' },
];

const WHY: Record<string, string> = {
  already_voted: 'Ten punkt ma już wynik głosowania.',
  more_ballots_than_present: 'Głosów jest więcej niż obecnych radnych. Sprawdź listę obecności.',
  not_checked_in: 'Ktoś z tej listy nie jest już oznaczony jako obecny. Zamknij to okno i spróbuj ponownie.',
  amendments_first: 'Najpierw rozstrzygnijcie poprawki do tego punktu.',
  votes_one_open_per_session: 'Trwa inne głosowanie. Zakończ je i spróbuj ponownie.',
  mfa_required: 'Najpierw potwierdź logowanie kodem z telefonu. Odśwież stronę.',
};

/** The chair enters a vote taken on the printed set (migration 070). */
export function PaperVote({ item, present, onSaved }: {
  item: AgendaItem; present: { id: string; name: string }[]; onSaved: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [type, setType] = useState<'open' | 'secret'>(item.vote_type ?? 'open');
  const [named, setNamed] = useState<Record<string, BallotChoice>>({});
  const [counts, setCounts] = useState<Record<BallotChoice, string>>({ for: '', against: '', abstain: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const cast = present.filter((p) => named[p.id]);
  const sum = type === 'open' ? cast.length : CHOICES.reduce((n, c) => n + (Number(counts[c.value]) || 0), 0);

  const save = async () => {
    const rest = present.length - sum;
    if (!confirm(`Zapisać wynik: ${CHOICES.map((c) => `${c.label} ${type === 'open' ? cast.filter((p) => named[p.id] === c.value).length : Number(counts[c.value]) || 0}`).join(', ')}?${rest > 0 ? ` Bez głosu: ${rest}.` : ''} Nie da się tego potem zmienić.`)) return;
    setBusy(true); setError(null);
    const { error: failure } = await createClient().rpc('record_paper_vote', {
      p_item_id: item.id, p_type: type,
      p_ballots: type === 'open' ? Object.fromEntries(cast.map((p) => [p.id, named[p.id]]))
        : Object.fromEntries(CHOICES.map((c) => [c.value, Number(counts[c.value]) || 0])),
    });
    setBusy(false);
    if (failure) {
      setError(Object.entries(WHY).find(([code]) => failure.message.includes(code))?.[1] ?? 'Nie udało się zapisać wyniku. Sprawdź połączenie i spróbuj ponownie.');
      return;
    }
    setOpen(false);
    onSaved();
  };

  return (
    <>
      <button onClick={() => setOpen(true)}
        className="press h-9 rounded-xl px-2.5 text-[13px] font-medium text-zinc-400 hover:bg-zinc-800/60 hover:text-zinc-200">
        Wpisz z kartek
      </button>
      <Sheet open={open} onClose={() => { if (!busy) setOpen(false); }} title="Wynik z kartek" description={item.title}>
        <div className="space-y-4">
          {!item.vote_type && (
            <Segmented label="Rodzaj głosowania" value={type} onChange={setType}
              options={[{ value: 'open', label: 'Jawne' }, { value: 'secret', label: 'Tajne' }]} />
          )}
          {!present.length ? (
            <p className="text-[14px] text-amber-300">Najpierw zaznacz na liście obecności, kto był na sali.</p>
          ) : type === 'open' ? (
            <ul className="space-y-3">
              {present.map((p) => (
                <li key={p.id} role="radiogroup" aria-label={p.name}>
                  <div className="mb-1 text-[14px] text-zinc-200">{p.name}</div>
                  <div className="grid grid-cols-3 gap-1 rounded-xl bg-zinc-950/60 p-1 ring-1 ring-zinc-800">
                    {CHOICES.map((c) => (
                      <button key={c.value} type="button" role="radio" aria-checked={named[p.id] === c.value} aria-label={`${p.name}: ${c.label}`}
                        onClick={() => setNamed(({ [p.id]: old, ...rest }) => (old === c.value ? rest : { ...rest, [p.id]: c.value }))}
                        className={clsx('h-10 rounded-lg text-[14px] font-medium', named[p.id] === c.value ? c.on : 'text-zinc-400 hover:text-zinc-200')}>
                        {c.short}
                      </button>
                    ))}
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <div className="grid grid-cols-3 gap-2">
              {CHOICES.map((c) => (
                <label key={c.value} className="text-[13px] text-zinc-400">
                  {c.label}
                  <input inputMode="numeric" value={counts[c.value]} placeholder="0"
                    onChange={(e) => setCounts((cur) => ({ ...cur, [c.value]: e.target.value.replace(/\D/g, '').slice(0, 3) }))}
                    className="mt-1 h-12 w-full rounded-xl border border-zinc-700 bg-zinc-800/80 px-3 text-center text-[18px] tabular-nums text-zinc-100 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/30" />
                </label>
              ))}
            </div>
          )}
          {!!present.length && (
            <p className={clsx('text-[13px] tabular-nums', sum > present.length ? 'text-red-400' : 'text-zinc-500')}>Głosów: {sum} · obecnych radnych: {present.length}</p>
          )}
          {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
          <button onClick={save} disabled={busy || !sum || sum > present.length}
            className="press h-12 w-full rounded-xl bg-indigo-600 text-[15px] font-semibold text-white hover:bg-indigo-500 disabled:opacity-40">
            {busy ? 'Zapisywanie…' : 'Zapisz wynik'}
          </button>
        </div>
      </Sheet>
    </>
  );
}
