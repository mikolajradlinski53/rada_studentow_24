import Link from 'next/link';
import { CalendarDays, ChevronRight, MapPin } from 'lucide-react';
import { plLong } from '@/lib/dates';
import { SessionRsvpCard } from '@/components/session/session-rsvp';
import { StartsIn } from '@/components/session/starts-in';
import type { Session, SessionRsvp } from '@/types/database';

/** Top of the home screen: when, where, and the answer, without opening the sitting. */
export function NextSitting({ org, session, voters, required, rsvps, myMandateId, canManage }: {
  org: string; session: Session; voters: { mandateId: string; name: string }[]; required: number; rsvps: SessionRsvp[]; myMandateId: string; canManage: boolean;
}) {
  return (
    <section aria-label="Najbliższe posiedzenie" className="mb-8 overflow-hidden rounded-2xl border border-indigo-800/60 bg-zinc-900/50">
      <Link href={`/${org}/sessions/${session.id}`} className="press group block bg-indigo-950/30 px-4 py-4 hover:bg-indigo-950/50 sm:px-5">
        <div className="flex items-center justify-between gap-3">
          <span className="text-[13px] font-medium text-indigo-300">Najbliższe posiedzenie</span>
          <span className="rounded-full bg-indigo-600 px-2.5 py-0.5 text-[12px] font-semibold tabular-nums text-white"><StartsIn at={session.scheduled_at} /></span>
        </div>
        <div className="mt-2 flex items-center gap-2">
          <h2 className="min-w-0 flex-1 text-[19px] font-semibold leading-snug tracking-tight text-zinc-50 [overflow-wrap:anywhere]">{session.title}</h2>
          <ChevronRight className="h-5 w-5 shrink-0 text-zinc-500 transition-transform group-hover:translate-x-0.5" aria-hidden />
        </div>
        <p className="mt-2 flex items-center gap-2 text-[14px] text-zinc-300"><CalendarDays className="h-4 w-4 shrink-0 text-zinc-500" aria-hidden /> {plLong(new Date(session.scheduled_at))}</p>
        {session.location && <p className="mt-1 flex items-center gap-2 text-[14px] text-zinc-300"><MapPin className="h-4 w-4 shrink-0 text-zinc-500" aria-hidden /> <span className="min-w-0 [overflow-wrap:anywhere]">{session.location}</span></p>}
      </Link>
      <SessionRsvpCard key={session.scheduled_at} embedded sessionId={session.id} myMandateId={myMandateId} canManage={canManage}
        canNudge={canManage} roster={voters} required={required} initial={rsvps} />
    </section>
  );
}
