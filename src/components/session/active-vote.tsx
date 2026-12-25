'use client';

import { useEffect, useRef } from 'react';
import { CloudOff } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { ElectionActive } from '@/components/session/election';
import { MotionVoteCard } from '@/components/session/motion-vote';
import { PendingVoters } from '@/components/session/pending-voters';
import { failed } from '@/lib/notify';
import { isVotingRole } from '@/lib/roles';
import { useBallot, type BallotCall } from '@/lib/use-ballot';
import type { LiveSessionData } from '@/lib/use-live-session';
import type { BallotChoice } from '@/types/database';

const refusal = (m: string, code?: string) =>
  m.includes('vote_not_open') ? 'Głosowanie zostało już zamknięte.'
    : code === '23505' ? 'Twój głos był już oddany wcześniej.'
    : m.includes('mfa_required') ? 'Najpierw potwierdź logowanie kodem z telefonu. Odśwież stronę.'
    : m.includes('not_checked_in') ? 'Głosować mogą tylko osoby obecne. Potwierdź obecność albo poproś prowadzącego o wpisanie na listę.'
    : m.includes('not_a_voting_member') ? 'Nie masz prawa głosu w tym głosowaniu.'
    : 'Nie udało się oddać głosu.';

/** The vote under way with my ballot. Stays mounted without one: a ballot may still be waiting for the network. */
export function ActiveVote({ live, isChair, onClose, closing }: { live: LiveSessionData; isChair: boolean; onClose: () => void; closing: boolean }) {
  const { activeVote, attendance, myMandate, myBallot, openVoterIds, presentCount, markMyBallot, refetch } = live;
  const { pending, send, dismiss } = useBallot();
  // The database has just said this vote is over; the refreshed state follows in a moment.
  const vote = pending?.state === 'late' && pending.voteId === activeVote?.id ? null : activeVote;
  const canVote = isVotingRole(myMandate?.role);
  const checkedIn = canVote && attendance.some((a) => a.mandate_id === myMandate?.id && (a.status === 'present' || a.status === 'late'));

  // By the time a delayed ballot gets through, another vote may be open.
  const shown = useRef<string | null>(null);
  useEffect(() => { shown.current = vote?.id ?? null; }, [vote?.id]);

  const cast = async (call: BallotCall, mark: BallotChoice): Promise<boolean> => {
    if (!vote || !myMandate || myBallot) return false;
    const answer = await send(vote, myMandate.id, call);
    if (answer.status !== 'accepted') void refetch();
    if (answer.status === 'refused') failed({ message: answer.message, code: answer.code ?? 'refused' }, refusal(answer.message, answer.code));
    if (answer.status !== 'accepted') return false;
    navigator.vibrate?.(40);
    if (shown.current === vote.id) markMyBallot(mark); // the server accepted it - show 'Głos oddany' now
    // Records participation only (never the choice) - keeps secret votes anonymous. Not awaited.
    createClient().rpc('log_audit', { p_action: 'ballot.cast', p_target_type: 'vote', p_target_id: vote.id, p_metadata: { vote_type: vote.vote_type } }).then(); // sent only once then() is called
    void refetch();
    return true;
  };

  const waiting = pending?.state === 'waiting' && pending.voteId === vote?.id;
  const notice = pending && !waiting ? pending : null;
  if (!vote && !notice) return null;

  return (
    <div className="space-y-3">
      {notice && (
        <div role="alert" className="rise rounded-2xl border border-amber-700/70 bg-amber-950/30 px-4 py-3.5">
          <p className="flex items-center gap-2 text-[15px] font-semibold text-amber-200">
            <CloudOff className="h-4 w-4 shrink-0" /> {notice.state === 'late' ? 'Twój głos nie dotarł na czas' : 'Twój głos czeka na sieć'}
          </p>
          <p className="mt-1 text-[14px] leading-snug text-zinc-300 [overflow-wrap:anywhere]">
            {notice.state === 'late' ? `Głosowanie „${notice.title}” skończyło się, zanim wróciła sieć. Głos nie jest policzony. Powiedz o tym prowadzącemu.`
              : `Głosowanie „${notice.title}” prawdopodobnie już się skończyło. Sprawdzimy to, gdy wróci sieć.`}
          </p>
          {notice.state === 'late' && (
            <button onClick={dismiss} className="press mt-3 h-10 rounded-xl border border-amber-700/70 px-4 text-[14px] font-medium text-amber-200 hover:bg-amber-950/40">Rozumiem</button>
          )}
        </div>
      )}
      {vote && (vote.vote_kind === 'election' ? (
        <ElectionActive
          key={vote.id}
          vote={vote}
          candidates={live.candidates}
          myMandate={canVote ? myMandate : null}
          myBallot={myBallot}
          isCheckedIn={checkedIn}
          isChair={isChair}
          presentCount={presentCount}
          waiting={waiting}
          onCast={(ids) => cast((signal) => createClient().rpc('cast_election_ballots', { p_vote_id: vote.id, p_mandate_id: myMandate!.id, p_candidate_ids: ids }).abortSignal(signal), 'for')}
          onClose={onClose}
          closing={closing}
        />
      ) : (
        <MotionVoteCard
          key={vote.id}
          vote={vote}
          voterIds={openVoterIds}
          myBallot={myBallot}
          myMandate={canVote ? myMandate : null}
          isCheckedIn={checkedIn}
          isChair={isChair}
          presentCount={presentCount}
          nameByMandate={new Map(attendance.map((a) => [a.mandate_id, a.mandate?.profile?.full_name ?? '-']))}
          waiting={waiting}
          onCast={(choice) => cast((signal) => createClient().rpc('cast_ballot', { p_vote_id: vote.id, p_mandate_id: myMandate!.id, p_choice: choice }).abortSignal(signal), choice)}
          onClose={onClose}
          closing={closing}
        />
      ))}
      {vote && isChair && <PendingVoters vote={vote} attendance={attendance} openVoterIds={openVoterIds} />}
    </div>
  );
}
