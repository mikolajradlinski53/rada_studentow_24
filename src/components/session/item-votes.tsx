'use client';

import { clsx } from 'clsx';
import { ElectionResultRow } from '@/components/session/election';
import { RESULT_TONE, resultLabel } from '@/components/session/tally';
import type { AgendaItem, Vote } from '@/types/database';

/** Closed votes of one agenda item, in short. */
export function ItemVotes({ votes, runoff }: { votes: Vote[]; runoff?: { sessionId: string; item: AgendaItem } }) {
  if (!votes.length) return null;
  const elections = votes.filter((v) => v.vote_kind === 'election'); // newest first
  return (
    <div className="mt-2 space-y-1.5">
      {votes.map((v) => !v.results_announced_at ? (
        <div key={v.id} className="pl-7 text-xs text-amber-300">Zakończone · wyniki ogłosi Komisja Skrutacyjna</div>
      ) : v.vote_kind === 'election' ? (
        <div key={v.id}>
          <div className="pl-7 text-xs font-medium text-amber-300">Wynik wyborów ({v.secret_cast_count} głosów)</div>
          <ElectionResultRow vote={v} runoff={runoff && v.id === elections[0].id ? { ...runoff, round: elections.length + 1 } : undefined} />
        </div>
      ) : (
        <div key={v.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs pl-7">
          {v.amendment_id && <span className="text-zinc-300">{v.title.split(':')[0]}</span>}
          <span className={clsx('pop rounded-full px-2 py-0.5 font-medium', RESULT_TONE[v.result ?? 'rejected'])}>
            {resultLabel(v)}
          </span>
          <span className="text-zinc-500">
            {v.vote_kind === 'opinion' ? 'Pozytywnie' : 'Za'}: {v.votes_for} · {v.vote_kind === 'opinion' ? 'Negatywnie' : 'Przeciw'}: {v.votes_against} · Wstrzym.: {v.votes_abstain}{v.on_paper && ' · z kartek'}
          </span>
        </div>
      ))}
    </div>
  );
}
