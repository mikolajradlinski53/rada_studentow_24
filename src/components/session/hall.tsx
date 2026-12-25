'use client';

import { useEffect, useMemo, useState } from 'react';
import { clsx } from 'clsx';
import { createClient } from '@/lib/supabase/client';
import { hallPlaces, initials, seatPeople, type Seat, type SeatTone } from '@/lib/hall';
import { isVotingRole } from '@/lib/roles';
import { fetchNamedBallots, type AttendanceWithMandate, type MandateWithProfile, type NamedBallot } from '@/lib/use-live-session';

const FILL: Record<SeatTone, string> = {
  empty: 'fill-zinc-800', present: 'fill-indigo-500', for: 'fill-emerald-500', against: 'fill-red-500', abstain: 'fill-zinc-400',
};
const INK: Record<SeatTone, string> = {
  empty: 'fill-zinc-500', present: 'fill-white', for: 'fill-white', against: 'fill-white', abstain: 'fill-zinc-950',
};

/** The chamber from above. Colours fade in from left to right; nothing moves. */
export function Hall({ seats, label, letters = false, className }: { seats: Seat[]; label: string; letters?: boolean; className?: string }) {
  const { places, outer } = useMemo(() => hallPlaces(seats.length), [seats.length]);
  const edge = outer + 0.5;
  return (
    <svg role="img" aria-label={label} viewBox={`${-edge} ${-edge} ${2 * edge} ${edge + 0.5}`} className={clsx('block w-full select-none', className)}>
      {places.map((p, i) => {
        const s = seats[i];
        const wave = { transitionDelay: `${Math.round((i / seats.length) * 500)}ms` };
        return (
          <g key={s.key} transform={`translate(${p.x.toFixed(3)} ${p.y.toFixed(3)})`}>
            <circle r={0.4} className={clsx('transition-[fill] duration-500', FILL[s.tone])} style={wave} />
            {letters && s.name && (
              <text aria-hidden textAnchor="middle" dy="0.11" fontSize="0.3" fontWeight="600" className={clsx('transition-[fill] duration-500', INK[s.tone])} style={wave}>{initials(s.name)}</text>
            )}
          </g>
        );
      })}
    </svg>
  );
}

const councillors = (roster: MandateWithProfile[]) =>
  roster.filter((m) => isVotingRole(m.role)).map((m) => ({ id: m.id, name: m.profile?.full_name ?? '-' }));

/** Who is in the room now. */
export function AttendanceHall({ roster, attendance, total, letters, className }: {
  roster: MandateWithProfile[]; attendance: AttendanceWithMandate[]; total: number; letters?: boolean; className?: string;
}) {
  const here = attendance.filter((a) => (a.status === 'present' || a.status === 'late') && isVotingRole(a.mandate?.role));
  const lit = new Map(here.map((a) => [a.mandate_id, { tone: 'present' as const, name: a.mandate?.profile?.full_name ?? '-' }]));
  return <Hall seats={seatPeople(councillors(roster), lit, total)} letters={letters} className={className}
    label={`Sala: ${here.length} z ${total} miejsc zajętych`} />;
}

export function missingToQuorum(present: number, required: number | undefined) {
  const n = Math.max(0, (required ?? 0) - present);
  return n ? `Do kworum brakuje ${n} ${n === 1 ? 'osoby' : 'osób'}` : null;
}

/** An announced OPEN vote on the seats. Never use for a secret one: there is nothing to point at. */
export function VoteHall({ voteId, roster, total, className }: { voteId: string; roster: MandateWithProfile[]; total: number; className?: string }) {
  const [rows, setRows] = useState<{ voteId: string; ballots: NamedBallot[] } | null>(null);
  useEffect(() => {
    let live = true;
    fetchNamedBallots(createClient(), voteId).then((b) => { if (live && b) setRows({ voteId, ballots: b }); });
    return () => { live = false; };
  }, [voteId]);
  // Grey seats first, then the colours run across the room.
  const ballots = rows?.voteId === voteId ? rows.ballots : [];
  const lit = new Map(ballots.map((b) => [b.mandateId, { tone: b.choice, name: b.name }]));
  return <Hall seats={seatPeople(councillors(roster), lit, total)} letters className={className} label="Głosy na sali" />;
}
