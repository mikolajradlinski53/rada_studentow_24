import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { electionNote, electionOutcome, electionRuleLabel } from '@/lib/election';
import { isVotingRole } from '@/lib/roles';
import { titleFromVote } from '@/lib/resolution';
import type { ProtocolData, ProtocolItem, ProtocolVote } from '@/lib/protocol';
import type { AttendanceStatus, FormalMotionType } from '@/types/database';

const FORMAL_LABEL: Record<FormalMotionType, string> = {
  break: 'Przerwa', extend_time: 'Przedłużenie czasu', close_list: 'Zamknięcie listy mówców',
  reconsider: 'Reasumpcja', other: 'Wniosek',
};

type Named = { mandate?: { profile?: { full_name?: string } | null } | null };
const nameOf = (r: Named) => r.mandate?.profile?.full_name ?? '-';

/** A failed query must stop the protocol: an empty list would read as "nobody was there". */
function loaded<T>(res: { data: T; error: { message: string } | null }): T {
  if (res.error) throw new Error(`protocol data: ${res.error.message}`);
  return res.data;
}

/**
 * Everything the protocol is made of, read through the caller's RLS in one
 * parallel round (+ one per vote for named lists / candidates). Speakers are
 * assigned to the agenda item that was current when they were given the floor.
 * Throws when anything fails to load.
 */
export async function loadProtocolData(supabase: SupabaseClient, sessionId: string, organId: string): Promise<ProtocolData | null> {
  const session = loaded(await supabase
    .from('sessions')
    .select('title, term_id, scheduled_at, location, opened_at, closed_at, organ:organs(name, short_name), term:terms(label), chair:profiles!sessions_chaired_by_fkey(full_name)')
    .eq('id', sessionId).eq('organ_id', organId).maybeSingle());
  if (!session) return null;

  const [qRes, attRes, rosterRes, agendaRes, votesRes, floorRes, resolutionsRes, notesRes] = await Promise.all([
    supabase.rpc('calculate_quorum', { p_session_id: sessionId }),
    supabase.from('attendance').select('mandate_id, status, mandate:mandates(profile:profiles(full_name))').eq('session_id', sessionId),
    supabase.from('mandates').select('id, role, profile:profiles(full_name)').eq('term_id', session.term_id).eq('is_active', true),
    supabase.from('agenda_items').select('id, position, title, item_type, started_at, ended_at')
      .eq('session_id', sessionId).eq('approval_status', 'approved').order('position'), // KR-approved agenda only (048)
    supabase.from('votes')
      .select('id, agenda_item_id, floor_request_id, amendment:amendments(no, old_text, new_text), title, question, vote_type, vote_kind, seats, election_rule, secret_cast_count, deciding_vote, on_paper, result, votes_for, votes_against, votes_abstain')
      .eq('session_id', sessionId).eq('status', 'closed').order('closed_at'),
    supabase.from('floor_requests')
      .select('id, kind, status, formal_type, minutes, called_at, mandate:mandates(profile:profiles(full_name))')
      .eq('session_id', sessionId).order('created_at'),
    supabase.from('resolutions').select('signature, title, vote_id').eq('session_id', sessionId).neq('status', 'revoked').order('number'),
    supabase.from('protocol_notes').select('agenda_item_id, body').eq('session_id', sessionId), // writers only (062)
  ]);
  const [q, att, roster, agenda] = [loaded(qRes), loaded(attRes), loaded(rosterRes), loaded(agendaRes)];
  const [votes, floor, resolutions, notes] = [loaded(votesRes), loaded(floorRes), loaded(resolutionsRes), loaded(notesRes)];

  // Per vote, in parallel: named ballots (open votes) or candidate results (elections).
  const voteRows = votes ?? [];
  const details: ProtocolVote[] = await Promise.all(voteRows.map(async (v) => {
    const entry: ProtocolVote = {
      title: v.title, question: v.question, voteType: v.vote_type, voteKind: v.vote_kind, deciding: v.deciding_vote, onPaper: v.on_paper, result: v.result,
      forN: v.votes_for, against: v.votes_against, abstain: v.votes_abstain,
    };
    // The whole change, also when it was too long for the question on the phones.
    const amendment = v.amendment as unknown as { no: number; old_text: string; new_text: string } | null;
    if (amendment) {
      const line = (s: string) => s.trim().replace(/\s+/g, ' ');
      entry.heading = `Poprawka ${amendment.no}`;
      entry.question = amendment.new_text.trim()
        ? `zamiast „${line(amendment.old_text)}” wpisać „${line(amendment.new_text)}”` : `wykreślić „${line(amendment.old_text)}”`;
    }
    if (v.vote_kind === 'election') {
      const [candsRes, countsRes] = await Promise.all([
        supabase.from('vote_candidates').select('id, name, position').eq('vote_id', v.id).order('position'),
        supabase.rpc('election_results', { p_vote_id: v.id }),
      ]);
      const [cands, counts] = [loaded(candsRes), loaded(countsRes)];
      const byId = new Map(((counts as { candidate_id: string; votes: number }[]) ?? []).map((r) => [r.candidate_id, r.votes]));
      const rows = (cands ?? []).map((c) => ({ id: c.id as string, name: c.name as string, votes: byId.get(c.id) ?? 0 }));
      const seats = v.seats ?? 1;
      const cast = v.secret_cast_count ?? 0;
      const o = electionOutcome(rows, seats, cast, v.election_rule, v.result !== 'no_quorum');
      entry.election = {
        seats, cast, rule: electionRuleLabel(v.election_rule), note: electionNote(o, v.election_rule),
        candidates: o.ranked.map((c) => ({ name: c.name, votes: c.votes, elected: o.electedIds.has(c.id) })),
      };
    } else if (v.vote_type === 'open') {
      const ballots = loaded(await supabase
        .from('ballots').select('choice, mandate:mandates(profile:profiles(full_name))').eq('vote_id', v.id));
      const voters = { for: [] as string[], against: [] as string[], abstain: [] as string[] };
      for (const b of (ballots ?? []) as unknown as (Named & { choice: 'for' | 'against' | 'abstain' })[]) voters[b.choice].push(nameOf(b));
      Object.values(voters).forEach((l) => l.sort((a, b) => a.localeCompare(b, 'pl')));
      entry.voters = voters;
    }
    return entry;
  }));
  const detailById = new Map(voteRows.map((v, i) => [v.id as string, details[i]]));

  const resList = (resolutions ?? []).map((r) => ({ signature: r.signature as string, title: titleFromVote(r.title as string), voteId: r.vote_id as string | null }));

  // Time window of each agenda item: from its start to its end (or the next start).
  const items = agenda ?? [];
  const notesByItem = new Map((notes ?? []).map((n) => [n.agenda_item_id as string, n.body as string]));
  const started = items.filter((i) => i.started_at).sort((a, b) => a.started_at!.localeCompare(b.started_at!));
  const windowOf = new Map(started.map((i, k) => [i.id as string, {
    from: i.started_at as string,
    to: (i.ended_at as string | null) ?? (started[k + 1]?.started_at as string | undefined) ?? '9999',
  }]));
  const floorRows = (floor ?? []) as unknown as ({ id: string; kind: string; status: string; formal_type: FormalMotionType | null; minutes: number | null; called_at: string | null } & Named)[];
  const spoke = floorRows.filter((f) => f.kind !== 'formal' && f.called_at);

  const protoItems: ProtocolItem[] = items.map((i) => {
    const w = windowOf.get(i.id);
    const speakers = w
      ? spoke.filter((f) => f.called_at! >= w.from && f.called_at! < w.to).map((f) => nameOf(f) + (f.kind === 'ad_vocem' ? ' (ad vocem)' : ''))
      : [];
    const itemVotes = voteRows.filter((v) => v.agenda_item_id === i.id && !v.floor_request_id);
    return {
      id: i.id, position: i.position, title: i.title, itemType: i.item_type, notes: notesByItem.get(i.id) ?? null,
      speakers,
      votes: itemVotes.map((v) => detailById.get(v.id)!),
      resolutions: resList.filter((r) => itemVotes.some((v) => v.id === r.voteId)).map(({ signature, title }) => ({ signature, title })),
    };
  });

  const voteByRequest = new Map(voteRows.filter((v) => v.floor_request_id).map((v) => [v.floor_request_id as string, detailById.get(v.id)!]));
  const motions = floorRows
    .filter((f) => f.kind === 'formal' && (f.status === 'done' || f.status === 'rejected'))
    .map((f) => ({
      label: (f.formal_type ? FORMAL_LABEL[f.formal_type] : 'Wniosek') + (f.minutes ? ` (${f.minutes} min)` : ''),
      requester: nameOf(f),
      accepted: f.status === 'done',
      vote: voteByRequest.get(f.id),
    }));

  // Councillors with no attendance row didn't show up: they belong on the absent list.
  const checkedIn = new Set((att ?? []).map((a) => a.mandate_id as string));
  const noShows = ((roster ?? []) as unknown as ({ id: string; role: string } & Named['mandate'])[])
    .filter((m) => m && isVotingRole(m.role) && !checkedIn.has(m.id))
    .map((m) => ({ name: m?.profile?.full_name ?? '-', status: 'absent' as AttendanceStatus }));

  const s = session as unknown as {
    title: string; scheduled_at: string; location: string | null; opened_at: string | null; closed_at: string | null;
    organ?: { name?: string; short_name?: string }; term?: { label?: string }; chair?: { full_name?: string } | null;
  };
  return {
    orgName: s.organ?.name ?? '',
    organShort: s.organ?.short_name ?? '',
    termLabel: s.term?.label ?? '',
    title: s.title,
    scheduledAt: s.scheduled_at,
    location: s.location,
    openedAt: s.opened_at,
    closedAt: s.closed_at,
    chairName: s.chair?.full_name ?? null,
    quorum: (q as ProtocolData['quorum']) ?? null,
    attendance: [
      ...(att ?? []).map((a) => ({ name: nameOf(a as unknown as Named), status: a.status as AttendanceStatus })),
      ...noShows,
    ],
    items: protoItems,
    otherVotes: voteRows.filter((v) => !v.agenda_item_id && !v.floor_request_id).map((v) => detailById.get(v.id)!),
    motions,
    resolutions: resList.map(({ signature, title }) => ({ signature, title })),
  };
}
