'use client';

import { useEffect, useState } from 'react';
import { clsx } from 'clsx';
import { Check } from 'lucide-react';
import { electionNote, electionOutcome } from '@/lib/election';
import { resultLabel, RESULT_TONE } from '@/components/session/tally';
import type { ElectionRule, SessionStatus, VoteKind, VoteResult, VoteType } from '@/types/database';

/** broadcast_state() (migration 057). */
export type BroadcastState = {
  status: SessionStatus;
  break_until: string | null;
  quorum: { present: number; total_seats: number; has_quorum: boolean } | null;
  item: { no: number; title: string } | null;
  speaker: string | null;
  open_vote: { title: string; kind: VoteKind; type: VoteType } | null;
  result: {
    id: string; title: string; kind: VoteKind; result: VoteResult | null; for: number; against: number; abstain: number;
    seats: number; cast: number; election_rule: ElectionRule; candidates: { id: string; name: string; votes: number }[] | null;
  } | null;
};
const strip = (t: string) => t.replace(/^(Głosowanie|Opinia|Wybory|Wniosek formalny):\s*/i, '');
const time = (iso: string) => new Date(iso).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Warsaw' });

/** Under the player: current item, speaker, vote and the last announced result. */
export function BroadcastStatePanel({ url, initial }: { url: string; initial: BroadcastState }) {
  const [s, setS] = useState(initial);
  const ended = ['closed', 'protocol_pending', 'archived'].includes(s.status);

  useEffect(() => {
    if (ended) return;
    const load = async () => {
      if (document.visibilityState !== 'visible') return;
      const res = await fetch(url).catch(() => null);
      if (res?.ok) setS((await res.json()) as BroadcastState); // otherwise keep the last known state
    };
    const timer = setInterval(() => { void load(); }, 6_000);
    document.addEventListener('visibilitychange', load);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', load); };
  }, [url, ended]);

  const r = s.result;
  const outcome = r?.candidates ? electionOutcome(r.candidates, r.seats, r.cast, r.election_rule) : null;
  const card = 'rounded-2xl border border-zinc-800 bg-zinc-900/50 p-4 sm:p-5';
  const kicker = 'text-[12px] font-semibold uppercase tracking-wide text-zinc-500';
  return (
    <div className="mt-5 grid items-start gap-3 sm:grid-cols-2" aria-live="polite">
      <div className={card}>
        {s.status !== 'in_progress' ? (
          <p className="text-[16px] text-zinc-200">{ended ? 'Posiedzenie zakończone' : 'Posiedzenie jeszcze się nie zaczęło'}</p>
        ) : s.break_until ? (
          <><p className={kicker}>Przerwa</p><p className="mt-1.5 text-[17px] font-semibold text-zinc-100">Wracamy o {time(s.break_until)}</p></>
        ) : s.open_vote ? (
          <>
            <p className="flex items-center gap-2 text-[12px] font-semibold uppercase tracking-wide text-emerald-300">
              <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-400" />
              Trwa {s.open_vote.kind === 'election' ? 'głosowanie w wyborach' : `głosowanie ${s.open_vote.type === 'secret' ? 'tajne' : 'jawne'}`}
            </p>
            <p className="mt-1.5 text-[17px] font-semibold leading-snug text-zinc-100 [overflow-wrap:anywhere]">{strip(s.open_vote.title)}</p>
          </>
        ) : (
          <>
            <p className={kicker}>{s.item ? `Teraz: punkt ${s.item.no}` : 'Posiedzenie trwa'}</p>
            {s.item && <p className="mt-1.5 text-[17px] font-semibold leading-snug text-zinc-100 [overflow-wrap:anywhere]">{s.item.title}</p>}
          </>
        )}
        {s.speaker && <p className="mt-3 text-[15px] text-zinc-300">Głos ma <span className="font-semibold text-zinc-100">{s.speaker}</span></p>}
        {s.quorum && <p className="mt-3 text-[13px] tabular-nums text-zinc-500">Obecni: {s.quorum.present} z {s.quorum.total_seats}, {s.quorum.has_quorum ? 'jest kworum' : 'brak kworum'}</p>}
      </div>

      {r && (
        <div className={card}>
          <p className={kicker}>Ostatni wynik</p>
          <p className="mt-1.5 text-[17px] font-semibold leading-snug text-zinc-100 [overflow-wrap:anywhere]">{strip(r.title)}</p>
          {outcome ? (
            <div className="mt-3 space-y-1.5">
              {outcome.ranked.map((c) => (
                <p key={c.id} className={clsx('flex justify-between gap-3 text-[15px]', outcome.electedIds.has(c.id) ? 'font-semibold text-amber-200' : 'text-zinc-300')}>
                  <span className="flex items-center gap-1.5">{outcome.electedIds.has(c.id) && <Check className="h-4 w-4" aria-label="wybrany/a" />}{c.name}</span>
                  <span className="tabular-nums">{c.votes}</span>
                </p>
              ))}
              {outcome.left > 0 && <p className="text-[13px] text-zinc-400">{electionNote(outcome, r.election_rule)}</p>}
            </div>
          ) : (
            <div className="mt-3 flex flex-wrap items-center gap-3 text-[14px]">
              <span className={clsx('rounded-full px-2.5 py-0.5 font-medium', RESULT_TONE[r.result ?? 'rejected'])}>{resultLabel({ result: r.result, vote_kind: r.kind })}</span>
              <span className="tabular-nums text-zinc-400">
                {r.kind === 'opinion' ? 'pozytywnie' : 'za'} {r.for} · {r.kind === 'opinion' ? 'negatywnie' : 'przeciw'} {r.against} · wstrzymało się {r.abstain}
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
