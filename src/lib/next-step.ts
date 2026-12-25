import type { Amendment } from '@/lib/use-amendments';
import type { AgendaItem, FloorRequest, Session, Vote } from '@/types/database';

/** What the person running the sitting should do now. */
export type Step =
  | { kind: 'start' | 'over' | 'vote' | 'break' | 'quorum' | 'close' | 'await' }
  | { kind: 'decide'; vote: Vote }
  | { kind: 'speaking' | 'floor' | 'motion'; request: FloorRequest }
  | { kind: 'amendments' | 'ballot' | 'item'; item: AgendaItem };

export const needsVote = (item: AgendaItem) => ['resolution', 'opinion', 'election'].includes(item.item_type);
const visible = (item: AgendaItem) => (item.approval_status ?? 'approved') === 'approved';

/** The vote that settled an item: not on an amendment or a motion, and with a quorum. */
const settled = (item: AgendaItem, votes: Vote[]) =>
  votes.some((v) => v.agenda_item_id === item.id && !v.amendment_id && !v.floor_request_id && v.result !== 'no_quorum');

/**
 * One suggestion at a time, in the order things happen in the room. It never
 * blocks anything: the whole agenda stays at hand next to it.
 */
export function nextStep({ session, items, activeVote, closedVotes, floorRequests, amendments, hasQuorum, onBreak }: {
  session: Pick<Session, 'status'>; items: AgendaItem[]; activeVote: Vote | null; closedVotes: Vote[];
  floorRequests: FloorRequest[]; amendments: Pick<Amendment, 'agenda_item_id' | 'status'>[]; hasQuorum: boolean; onBreak: boolean;
}): Step {
  if (session.status === 'draft' || session.status === 'scheduled') return { kind: 'start' };
  if (session.status !== 'in_progress') return { kind: 'over' };
  if (activeVote) return { kind: 'vote' };
  const tie = closedVotes.find((v) => v.result === 'tie' && v.results_announced_at && v.vote_kind !== 'election');
  if (tie) return { kind: 'decide', vote: tie };
  if (onBreak) return { kind: 'break' };

  const current = items.find((i) => i.status === 'in_progress');
  if (!hasQuorum && !items.some((i) => i.status !== 'pending')) return { kind: 'quorum' };

  const speaking = floorRequests.find((r) => r.status === 'speaking');
  const motion = floorRequests.find((r) => r.status === 'waiting' && r.kind === 'formal');
  const waiting = floorRequests.find((r) => r.status === 'waiting' && r.kind !== 'formal');
  if (motion) return { kind: 'motion', request: motion };
  if (speaking) return { kind: 'speaking', request: speaking };
  if (waiting) return { kind: 'floor', request: waiting };

  if (current && visible(current) && needsVote(current) && !settled(current, closedVotes)) {
    return amendments.some((a) => a.agenda_item_id === current.id && a.status === 'proposed')
      ? { kind: 'amendments', item: current } : { kind: 'ballot', item: current };
  }
  const rest = items.filter((i) => i.status === 'pending' && visible(i));
  // The one after the current item; something skipped earlier comes back at the end.
  const next = rest.find((i) => !current || i.position > current.position) ?? rest[0];
  if (next) return { kind: 'item', item: next };
  return { kind: closedVotes.some((v) => !v.results_announced_at) ? 'await' : 'close' };
}
