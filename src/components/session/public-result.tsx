import { clsx } from 'clsx';
import { Check } from 'lucide-react';
import { electionNote, electionOutcome } from '@/lib/election';
import { resultLabel, RESULT_TONE } from '@/components/session/tally';
import type { ElectionRule, VoteKind, VoteResult } from '@/types/database';

/** An announced result as broadcast_state() and public_sitting() give it. */
export type PublicVoteResult = {
  id: string; title: string; kind: VoteKind; result: VoteResult | null; for: number; against: number; abstain: number;
  seats: number; cast: number; election_rule: ElectionRule; candidates: { id: string; name: string; votes: number }[] | null;
};

export const voteTitle = (t: string) => t.replace(/^(Głosowanie|Opinia|Wybory|Wniosek formalny):\s*/i, '');

export function PublicResult({ r }: { r: PublicVoteResult }) {
  if (r.candidates) {
    const outcome = electionOutcome(r.candidates, r.seats, r.cast, r.election_rule, r.result !== 'no_quorum');
    return (
      <div className="mt-3 space-y-1.5">
        {outcome.ranked.map((c) => (
          <p key={c.id} className={clsx('flex justify-between gap-3 text-[15px]', outcome.electedIds.has(c.id) ? 'font-semibold text-amber-200' : 'text-zinc-300')}>
            <span className="flex items-center gap-1.5">{outcome.electedIds.has(c.id) && <Check className="h-4 w-4" aria-label="wybrany/a" />}{c.name}</span>
            <span className="tabular-nums">{c.votes}</span>
          </p>
        ))}
        {outcome.left > 0 && <p className="text-[13px] text-zinc-400">{electionNote(outcome, r.election_rule)}</p>}
      </div>
    );
  }
  return (
    <div className="mt-3 flex flex-wrap items-center gap-3 text-[14px]">
      <span className={clsx('rounded-full px-2.5 py-0.5 font-medium', RESULT_TONE[r.result ?? 'rejected'])}>{resultLabel({ result: r.result, vote_kind: r.kind })}</span>
      <span className="tabular-nums text-zinc-400">
        {r.kind === 'opinion' ? 'pozytywnie' : 'za'} {r.for} · {r.kind === 'opinion' ? 'negatywnie' : 'przeciw'} {r.against} · wstrzymało się {r.abstain}
      </span>
    </div>
  );
}
