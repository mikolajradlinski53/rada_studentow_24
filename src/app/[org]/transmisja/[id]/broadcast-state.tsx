'use client';

import { useEffect, useState } from 'react';
import { PublicResult, voteTitle, type PublicVoteResult } from '@/components/session/public-result';
import type { SessionStatus, VoteKind, VoteType } from '@/types/database';

/** broadcast_state() (migration 057). */
export type BroadcastState = {
  status: SessionStatus;
  break_until: string | null;
  quorum: { present: number; total_seats: number; has_quorum: boolean } | null;
  item: { no: number; title: string } | null;
  speaker: string | null;
  open_vote: { title: string; kind: VoteKind; type: VoteType } | null;
  result: PublicVoteResult | null;
};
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
  const card = 'rounded-2xl border border-zinc-800 bg-zinc-900/50 p-4 sm:p-5';
  const kicker = 'text-[12px] font-semibold uppercase tracking-wide text-zinc-500';
  return (
    <div className="mt-5 grid items-start gap-3 sm:grid-cols-2" aria-live="polite">
      <div className={card}>
        {s.status !== 'in_progress' ? (
          <p className="text-[16px] text-zinc-200">{ended ? 'Posiedzenie zakończone' : s.status === 'cancelled' ? 'Posiedzenie zostało odwołane' : 'Posiedzenie jeszcze się nie zaczęło'}</p>
        ) : s.break_until ? (
          <><p className={kicker}>Przerwa</p><p className="mt-1.5 text-[17px] font-semibold text-zinc-100">Wracamy o {time(s.break_until)}</p></>
        ) : s.open_vote ? (
          <>
            <p className="flex items-center gap-2 text-[12px] font-semibold uppercase tracking-wide text-emerald-300">
              <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-400" />
              Trwa {s.open_vote.kind === 'election' ? 'głosowanie w wyborach' : `głosowanie ${s.open_vote.type === 'secret' ? 'tajne' : 'jawne'}`}
            </p>
            <p className="mt-1.5 text-[17px] font-semibold leading-snug text-zinc-100 [overflow-wrap:anywhere]">{voteTitle(s.open_vote.title)}</p>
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
          <p className="mt-1.5 text-[17px] font-semibold leading-snug text-zinc-100 [overflow-wrap:anywhere]">{voteTitle(r.title)}</p>
          <PublicResult r={r} />
        </div>
      )}
    </div>
  );
}
