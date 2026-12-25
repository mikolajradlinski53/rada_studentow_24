'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import type { Vote } from '@/types/database';

type Answer = { error: { message?: string; code?: string } | null };
/** The call to the database, so that both kinds of ballots go the same way. */
export type BallotCall = (signal: AbortSignal) => PromiseLike<Answer>;
/** A ballot on its way with no network, or one that came too late. Never says how somebody votes. */
export type PendingBallot = { voteId: string; title: string; state: 'waiting' | 'late' };

/** No answer from the database, as opposed to a refusal. */
const noAnswer = ({ error }: Answer) => !!error && (!error.code || /^PGRST00/.test(error.code));

async function attempt(call: BallotCall): Promise<Answer> {
  const cut = new AbortController();
  const timer = setTimeout(() => cut.abort(), 10_000); // a half-dead wi-fi can hang for minutes
  try { return await call(cut.signal); } catch (e) { return { error: { message: String(e) } }; } finally { clearTimeout(timer); }
}

/** Until the network says it is back, at most `ms`. */
const pause = (ms: number) => new Promise<void>((resolve) => {
  const go = () => { clearTimeout(timer); window.removeEventListener('online', go); resolve(); };
  const timer = setTimeout(go, ms);
  window.addEventListener('online', go);
});

/** Did an earlier try get through, with only the answer lost? */
const receipt = (vote: Vote, mandateId: string): BallotCall => async (signal) => {
  const { data, error } = await createClient().from(vote.vote_type === 'open' ? 'ballots' : 'secret_ballot_receipts')
    .select('id').eq('vote_id', vote.id).eq('mandate_id', mandateId).limit(1).abortSignal(signal);
  return { error: error ?? (data.length ? null : { code: 'none' }) };
};

/**
 * Sends a ballot and, when the network is gone, keeps trying until the database
 * answers. The database decides: one ballot a person, none after the vote ends.
 * The ballot lives in memory only: a choice, least of all a secret one, is never
 * left on the phone.
 */
export function useBallot() {
  const [pending, setPending] = useState<PendingBallot | null>(null);
  const sending = useRef<string | null>(null);

  const send = useCallback(async (vote: Vote, mandateId: string, call: BallotCall): Promise<{ status: 'accepted' | 'late' | 'busy' } | { status: 'refused'; message: string; code?: string }> => {
    if (sending.current === vote.id) return { status: 'busy' };
    sending.current = vote.id;
    const title = vote.title.replace(/^(Głosowanie|Opinia|Wybory):\s*/i, '');
    const persist = async (what: BallotCall, tries: { n: number }) => {
      for (;;) {
        const answer = await attempt(what);
        if (!noAnswer(answer)) return answer;
        setPending({ voteId: vote.id, title, state: 'waiting' });
        await pause(Math.min(8000, 1000 * 2 ** tries.n++) + Math.random() * 500);
      }
    };
    try {
      const tries = { n: 0 };
      const { error } = await persist(call, tries);
      const again = tries.n > 0;
      if (!error || (again && error.code === '23505')) { setPending(null); return { status: 'accepted' }; }
      if (again && error.message?.includes('vote_not_open')) {
        const { error: missing } = await persist(receipt(vote, mandateId), tries);
        if (!missing) { setPending(null); return { status: 'accepted' }; }
        setPending({ voteId: vote.id, title, state: 'late' });
        return { status: 'late' };
      }
      setPending(null);
      return { status: 'refused', message: error.message ?? '', code: error.code };
    } finally {
      sending.current = null;
    }
  }, []);

  // Closing the app now would lose the ballot.
  const waiting = pending?.state === 'waiting';
  useEffect(() => {
    if (!waiting) return;
    const ask = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [waiting]);

  return { pending, send, dismiss: useCallback(() => setPending(null), []) };
}
