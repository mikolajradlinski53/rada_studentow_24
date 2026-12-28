import { createServerSupabase } from '@/lib/supabase/server';
import { notFound, redirect } from 'next/navigation';
import Link from 'next/link';
import { clsx } from 'clsx';
import { CalendarDays, CalendarPlus, ChevronLeft, FileText, Gavel, Printer, MapPin, MonitorUp, Radio, ScrollText, Users } from 'lucide-react';
import { AgendaEditor } from '@/components/session/agenda-editor';
import { ChangeSitting, RestoreSitting } from '@/components/session/change-sitting';
import { StartSessionButtonClient } from '@/components/session/start-session-button';
import { loadPeople, loadTasks, plDate } from '@/lib/tasks';
import { TaskList } from '@/components/tasks/tasks';
import { DeleteTrialButton } from '@/components/session/delete-trial-button';
import { CreateResolutionButton } from '@/components/session/create-resolution-button';
import { getOrgContext } from '@/lib/org';
import { isVotingRole } from '@/lib/roles';
import { plLong } from '@/lib/dates';
import { requiredSeats } from '@/lib/quorum';
import type { SessionRsvp, SessionStatus } from '@/types/database';
import { SessionRsvpCard } from '@/components/session/session-rsvp';
import { ScrutinyCommittee } from '@/components/session/scrutiny-committee';

const STATUS: Record<SessionStatus, { label: string; tone: string }> = {
  draft: { label: 'Szkic', tone: 'bg-zinc-800 text-zinc-400' },
  scheduled: { label: 'Zaplanowane', tone: 'bg-sky-900/40 text-sky-300' },
  in_progress: { label: 'Trwa', tone: 'bg-emerald-900/50 text-emerald-300' },
  closed: { label: 'Zakończone', tone: 'bg-zinc-800 text-zinc-400' },
  protocol_pending: { label: 'Protokół w przygotowaniu', tone: 'bg-amber-900/40 text-amber-300' },
  archived: { label: 'Archiwum', tone: 'bg-zinc-800 text-zinc-500' },
  cancelled: { label: 'Odwołane', tone: 'bg-red-900/40 text-red-300' },
};

export default async function SessionDetailPage({
  params,
}: {
  params: Promise<{ org: string; id: string }>;
}) {
  const { org, id } = await params;
  const ctx = await getOrgContext(org);
  if (!ctx) notFound();

  const supabase = await createServerSupabase();

  const { data: session } = await supabase
    .from('sessions')
    .select(`
      *,
      organ:organs(name, short_name, total_seats, quorum_type, quorum_value),
      term:terms(label, total_seats),
      chair_profile:profiles!sessions_chaired_by_fkey(full_name)
    `)
    .eq('id', id)
    .eq('organ_id', ctx.organId)
    .maybeSingle();

  if (!session) notFound();
  if (session.kind === 'circular') redirect(`/${org}/circular/${id}`);

  const [{ data: agendaItems }, { data: passedVotes }, { data: resolutions }, { data: { user } }, { data: rsvps }, { data: roster }] = await Promise.all([
    supabase.from('agenda_items').select('*, attachments:agenda_attachments(*)').eq('session_id', id).order('position'),
    // Adopted motions/opinions only: formal motions and elections never become a resolution.
    supabase.from('votes').select('id, title').eq('session_id', id).eq('status', 'closed').eq('result', 'passed')
      .is('floor_request_id', null).is('amendment_id', null).neq('vote_kind', 'election').order('closed_at'),
    supabase.from('resolutions').select('id, vote_id, signature, title, status').eq('session_id', id),
    supabase.auth.getUser(),
    supabase.rpc('session_rsvp_list', { p_session_id: id }),
    supabase.from('mandates').select('id, role, profile:profiles(full_name, email)').eq('term_id', session.term_id).eq('is_active', true),
  ]);

  const resByVote = new Map((resolutions ?? []).map((r) => [r.vote_id, r]));
  const canManage = ctx.role === 'admin' || ctx.role === 'chair' || session.chaired_by === user?.id;
  const canStart = canManage && (session.status === 'scheduled' || session.status === 'draft');
  const isLive = session.status === 'in_progress';
  const cancelled = session.status === 'cancelled';
  const showProtocol = !cancelled && (canManage || ctx.role === 'secretary' || ['protocol_pending', 'closed', 'archived'].includes(session.status));
  const status = STATUS[session.status as SessionStatus];
  const upcoming = session.status === 'scheduled' || session.status === 'draft';

  // Before and during a real sitting: what is still to be done from earlier ones.
  const canManageTasks = ctx.role === 'admin' || ctx.role === 'chair';
  const showTasks = (upcoming || isLive) && !session.trial_seats && session.term_id === ctx.termId;
  const [openTasks, taskPeople] = showTasks
    ? await Promise.all([loadTasks(supabase, ctx.termId, { openOnly: true }), canManageTasks ? loadPeople(supabase, ctx.termId) : []])
    : [[], []];

  // Voting members = councillors (chair, protokolant, KR, SKW, admins hold no seat).
  const rosterRows = (roster as unknown as { id: string; role: string; profile: { full_name: string; email: string } | null }[]) ?? [];
  const voters = rosterRows
    .filter((m) => isVotingRole(m.role))
    .map((m) => ({ mandateId: m.id, name: m.profile?.full_name ?? '-' }))
    .sort((a, b) => a.name.localeCompare(b.name, 'pl'));
  const organQ = (session as { organ?: { total_seats?: number; quorum_type?: string; quorum_value?: number | null } }).organ;
  const trial = !!session.trial_seats;
  // An ended term keeps the seats it had (migration 065).
  const termSeats = (session as { term?: { total_seats?: number | null } }).term?.total_seats;
  const seats = session.trial_seats ?? termSeats ?? organQ?.total_seats ?? voters.length;
  const required = requiredSeats(seats, organQ, trial);

  const organ = (session as { organ?: { short_name?: string; total_seats?: number } }).organ;
  const term = (session as { term?: { label?: string } }).term?.label;
  const chair = (session as { chair_profile?: { full_name?: string } | null }).chair_profile?.full_name;

  return (
    <div>
      <Link href={`/${org}/sessions`}
        className="press -ml-2 mb-3 inline-flex h-9 items-center gap-0.5 rounded-xl pl-1 pr-3 text-[15px] text-indigo-300 hover:bg-zinc-800/40">
        <ChevronLeft className="h-5 w-5" /> Posiedzenia
      </Link>

      {/* Header */}
      <div className="mb-8">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className={clsx('inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[12px] font-medium', status.tone)}>
            {isLive && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />}
            {status.label}
          </span>
          {trial && <span className="rounded-full bg-sky-900/40 px-2.5 py-0.5 text-[12px] font-medium text-sky-300">Próba</span>}
          {session.session_type === 'extraordinary' && (
            <span className="rounded-full border border-amber-800/80 px-2.5 py-0.5 text-[12px] text-amber-400">Nadzwyczajne</span>
          )}
        </div>
        <h1 className="mt-3 text-[24px] font-semibold leading-tight tracking-tight text-zinc-50">{session.title}</h1>

        <dl className="mt-4 overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-900/50">
          <Meta icon={CalendarDays} label="Termin">{plLong(new Date(session.scheduled_at))}</Meta>
          {session.location && <Meta icon={MapPin} label="Miejsce">{session.location}</Meta>}
          <Meta icon={Users} label="Organ">
            {organ?.short_name}{term && <span className="text-zinc-500"> · kadencja {term}</span>}
          </Meta>
          {chair && <Meta icon={Radio} label="Prowadzi">{chair}</Meta>}
        </dl>

        {cancelled && (
          <div className="mt-3 rounded-2xl border border-red-900/60 bg-red-950/20 px-4 py-3.5">
            <p className="text-[15px] font-medium text-red-300">To posiedzenie się nie odbędzie.</p>
            {session.cancel_reason && <p className="mt-1 whitespace-pre-line text-[15px] text-zinc-200 [overflow-wrap:anywhere]">{session.cancel_reason}</p>}
          </div>
        )}

        <div className="mt-3 flex flex-wrap gap-2">
          {!cancelled && (
            <a href={`/api/sessions/${session.id}/ics`}
              className="press inline-flex h-10 items-center gap-1.5 rounded-xl border border-zinc-700 px-3.5 text-[13px] font-medium text-zinc-200 hover:border-zinc-500">
              <CalendarPlus className="h-4 w-4" /> Dodaj do kalendarza
            </a>
          )}
          {canStart && <ChangeSitting key={`${session.scheduled_at} ${session.mode}`} session={session} answers={(rsvps as SessionRsvp[] | null)?.length ?? 0} />}
          {canManage && (upcoming || isLive) && (
            <Link href={`/${org}/projector/${session.id}`} target="_blank"
              className="press inline-flex h-10 items-center gap-1.5 rounded-xl border border-zinc-700 px-3.5 text-[13px] font-medium text-zinc-200 hover:border-zinc-500">
              <MonitorUp className="h-4 w-4" /> Widok rzutnika
            </Link>
          )}
          {canManage && (upcoming || isLive) && (
            <Link href={`/${org}/prowadzenie/${session.id}`}
              className="press inline-flex h-10 items-center gap-1.5 rounded-xl border border-zinc-700 px-3.5 text-[13px] font-medium text-zinc-200 hover:border-zinc-500">
              <Gavel className="h-4 w-4" /> Tryb prowadzącego
            </Link>
          )}
          {(canManage || ctx.role === 'secretary') && (upcoming || isLive) && (
            <Link href={`/${org}/sessions/${session.id}/druk`}
              className="press inline-flex h-10 items-center gap-1.5 rounded-xl border border-zinc-700 px-3.5 text-[13px] font-medium text-zinc-200 hover:border-zinc-500">
              <Printer className="h-4 w-4" /> Zestaw do druku
            </Link>
          )}
          {cancelled && canManage && <RestoreSitting sessionId={session.id} />}
        </div>

        {(canStart || isLive || showProtocol) && (
          <div className="mt-4 flex flex-col gap-2.5 sm:flex-row">
            {canStart && <StartSessionButtonClient sessionId={session.id} org={org}
              waitingForKr={(agendaItems ?? []).filter((i) => i.approval_status !== 'approved').length} />}
            {isLive && (
              <Link href={`/${org}/sessions/${session.id}/live`}
                className="press flex h-12 items-center justify-center gap-2 rounded-xl bg-emerald-600 px-5 text-[15px] font-semibold text-white hover:bg-emerald-500">
                <span className="h-2 w-2 animate-pulse rounded-full bg-white" /> Wejdź na posiedzenie
              </Link>
            )}
            {showProtocol && (
              <Link href={`/${org}/sessions/${session.id}/protocol`}
                className="press flex h-12 items-center justify-center gap-2 rounded-xl border border-zinc-700 px-5 text-[15px] font-medium text-zinc-200 hover:border-zinc-500">
                <ScrollText className="h-4 w-4" /> Protokół
              </Link>
            )}
          </div>
        )}
      </div>

      {upcoming && (
        <section className="mb-8">
          <h2 className="mb-2.5 text-[13px] font-medium uppercase tracking-wide text-zinc-500">Obecność</h2>
          <SessionRsvpCard key={session.scheduled_at} sessionId={session.id} myMandateId={ctx.mandateId} canManage={canManage}
            canNudge={canManage && session.status === 'scheduled' && !trial}
            roster={voters} required={required} initial={(rsvps as SessionRsvp[]) ?? []} />
        </section>
      )}

      {/* Komisja Skrutacyjna: appointed per sitting (migration 044) */}
      {['draft', 'scheduled', 'in_progress'].includes(session.status) && (
        <section className="mb-8">
          <ScrutinyCommittee org={org} sessionId={session.id} canManage={canManage}
            members={rosterRows.filter((m) => m.profile?.email).map((m) => ({ name: m.profile!.full_name, email: m.profile!.email }))} />
        </section>
      )}

      {/* Agenda */}
      <section>
        <div className="mb-2.5 flex items-baseline justify-between">
          <h2 className="text-[13px] font-medium uppercase tracking-wide text-zinc-500">Porządek obrad</h2>
          {(agendaItems?.length ?? 0) > 0 && (
            <span className="text-[13px] tabular-nums text-zinc-500">{agendaItems!.length} pkt</span>
          )}
        </div>
        {/* After the sitting the agenda is a record: only materials can still be added. */}
        <AgendaEditor sessionId={session.id} initialItems={agendaItems ?? []} canEdit={canManage && upcoming}
          canManageMaterials={canManage} canEditVoting={canManage && (upcoming || isLive)}
          orgId={ctx.org.id} myMandateId={ctx.mandateId} canReview={ctx.role === 'auditor' && (upcoming || isLive)} canAmend={upcoming || isLive} />
      </section>

      {openTasks.length > 0 && (
        <section className="mt-8">
          <h2 className="mb-2.5 text-[13px] font-medium uppercase tracking-wide text-zinc-500">Sprawy do rozliczenia</h2>
          <TaskList org={org} tasks={openTasks} people={taskPeople} canManage={canManageTasks} myMandateId={ctx.mandateId} today={plDate()} />
        </section>
      )}

      {/* Resolutions from passed votes */}
      {!trial && (passedVotes?.length ?? 0) > 0 && (
        <section className="mt-8">
          <h2 className="mb-2.5 text-[13px] font-medium uppercase tracking-wide text-zinc-500">Uchwały</h2>
          <div className="overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-900/50">
            {passedVotes!.map((v, i) => {
              const res = resByVote.get(v.id);
              return (
                <div key={v.id} className={clsx('flex items-center gap-3 px-4 py-3', i > 0 && 'border-t border-zinc-800/80')}>
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-indigo-900/40 text-indigo-300">
                    <FileText className="h-4 w-4" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[15px] text-zinc-100">
                      {res ? res.signature : v.title.replace(/^Głosowanie:\s*/i, '')}
                    </div>
                    <div className="text-[13px] text-zinc-500">{res ? 'Uchwała utworzona' : 'Głosowanie przyjęte'}</div>
                  </div>
                  {res ? (
                    <Link href={`/${org}/resolutions/${res.id}`}
                      className="press flex h-9 shrink-0 items-center rounded-xl border border-zinc-700 px-3.5 text-[13px] font-medium text-zinc-200 hover:border-zinc-500">
                      Otwórz
                    </Link>
                  ) : canManage ? (
                    <CreateResolutionButton org={org} voteId={v.id} />
                  ) : null}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {trial && canManage && <DeleteTrialButton org={org} sessionId={session.id} />}
    </div>
  );
}

function Meta({ icon: Icon, label, children }: { icon: typeof CalendarDays; label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-start gap-3 border-t border-zinc-800/80 px-4 py-3 first:border-t-0">
      <Icon className="mt-0.5 h-4 w-4 shrink-0 text-zinc-500" aria-hidden />
      <dt className="sr-only">{label}</dt>
      <dd className="min-w-0 text-[15px] text-zinc-200">{children}</dd>
    </div>
  );
}
