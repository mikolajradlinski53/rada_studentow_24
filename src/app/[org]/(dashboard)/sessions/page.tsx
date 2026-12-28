import { createServerSupabase } from '@/lib/supabase/server';
import { EmptyIcon } from '@/components/ui/empty-icon';
import { notFound } from 'next/navigation';
import Link from 'next/link';
import { clsx } from 'clsx';
import { BarChart3, CalendarPlus, ChevronRight, ListChecks, Megaphone, MapPin, Plus, Vote, FilePen } from 'lucide-react';
import { getAuthUser, getOrgContext } from '@/lib/org';
import { requiredSeats } from '@/lib/quorum';
import { isVotingRole } from '@/lib/roles';
import { NextSitting } from '@/components/session/next-sitting';
import { IntroCard } from '@/components/ui/intro-card';
import { plDay, plLong, plMonthShort, plRelativeDay, plTime, plWeekdayShort } from '@/lib/dates';
import type { Session, SessionRsvp, SessionStatus } from '@/types/database';
import { InstallPrompt } from '@/components/pwa/install-prompt';
import { NotificationNudge } from '@/components/pwa/notification-toggle';

const STATUS_CONFIG: Record<SessionStatus, { label: string; color: string }> = {
  draft: { label: 'Szkic', color: 'bg-zinc-800 text-zinc-400' },
  scheduled: { label: 'Zaplanowane', color: 'bg-sky-900/40 text-sky-300' },
  in_progress: { label: 'Trwa', color: 'bg-emerald-900/50 text-emerald-300' },
  closed: { label: 'Zakończone', color: 'bg-zinc-800 text-zinc-400' },
  protocol_pending: { label: 'Protokół', color: 'bg-amber-900/40 text-amber-300' },
  archived: { label: 'Archiwum', color: 'bg-zinc-800 text-zinc-500' },
  cancelled: { label: 'Odwołane', color: 'bg-red-900/40 text-red-300' },
};

const UPCOMING: SessionStatus[] = ['in_progress', 'scheduled', 'draft'];

/** A called-off sitting stays among the coming ones until its day passes. */
function isUpcoming(s: Session) {
  return UPCOMING.includes(s.status) || (s.status === 'cancelled' && new Date(s.scheduled_at).getTime() > Date.now() - 12 * 3600_000);
}

/** Its time passed hours ago and nobody opened it. */
function isOver(s: Session) {
  return new Date(s.scheduled_at).getTime() < Date.now() - 6 * 3600_000;
}

function openOnly<T extends { closes_at: string | null }>(rows: T[]) {
  const now = Date.now();
  return rows.filter((p) => !p.closes_at || new Date(p.closes_at).getTime() > now);
}

export default async function SessionsPage({ params }: { params: Promise<{ org: string }> }) {
  const { org } = await params;
  const ctx = await getOrgContext(org);
  if (!ctx) notFound();

  const supabase = await createServerSupabase();

  // Scope sessions to THIS org's organ (isolation: no cross-org rows leak in).
  const { data } = await supabase
    .from('sessions')
    .select('*')
    .eq('organ_id', ctx.organId)
    .order('scheduled_at', { ascending: false });
  const sessions = (data as Session[]) ?? [];
  const { data: pollRows } = await supabase
    .from('polls').select('id, title, closes_at, closed_at').eq('term_id', ctx.termId).is('closed_at', null)
    .order('created_at', { ascending: false });
  const openPolls = openOnly((pollRows as { id: string; title: string; closes_at: string | null }[]) ?? []);

  // Members care about what's next: live first, then the nearest upcoming.
  const upcoming = sessions
    .filter(isUpcoming)
    .sort((a, b) =>
      a.status === 'in_progress' ? -1 : b.status === 'in_progress' ? 1 : a.scheduled_at.localeCompare(b.scheduled_at));
  const past = sessions.filter((s) => !isUpcoming(s));

  // The nearest one opens the screen, with the answer at hand. During a sitting the live row does.
  const next = upcoming.some((s) => s.status === 'in_progress' && s.opened_at) ? null
    : upcoming.find((s) => s.status === 'scheduled' && s.kind !== 'circular' && !s.trial_seats && !isOver(s)) ?? null;
  const user = await getAuthUser();
  const [{ data: rsvps }, { data: roster }, { data: organ }] = next ? await Promise.all([
    supabase.rpc('session_rsvp_list', { p_session_id: next.id }),
    supabase.from('mandates').select('id, role, profile:profiles(full_name)').eq('term_id', next.term_id).eq('is_active', true),
    supabase.from('organs').select('total_seats, quorum_type, quorum_value').eq('id', ctx.organId).maybeSingle(),
  ]) : [{ data: null }, { data: null }, { data: null }];
  const voters = ((roster as unknown as { id: string; role: string; profile: { full_name: string } | null }[] | null) ?? [])
    .filter((m) => isVotingRole(m.role)).map((m) => ({ mandateId: m.id, name: m.profile?.full_name ?? '-' }))
    .sort((a, b) => a.name.localeCompare(b.name, 'pl'));

  const canCreate = ctx.role === 'admin' || ctx.role === 'chair';

  return (
    <div>
      <InstallPrompt />
      {ctx.mandateId && !user?.user_metadata?.intro_done && <IntroCard org={org} />}

      <div className="mb-6 flex items-end justify-between gap-3 md:mb-8">
        <div className="min-w-0">
          <h1 className="text-[22px] font-semibold tracking-tight text-zinc-50">Posiedzenia</h1>
          <p className="mt-1 truncate text-sm text-zinc-500">{ctx.organShortName || ctx.org.name}</p>
        </div>
        {canCreate && (
          <Link
            href={`/${org}/sessions/new`}
            aria-label="Nowe posiedzenie"
            className="press flex h-10 shrink-0 items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 text-sm font-semibold text-white hover:bg-indigo-500"
          >
            <Plus className="h-4 w-4" />
            <span className="sm:hidden">Nowe</span><span className="hidden sm:inline">Nowe posiedzenie</span>
          </Link>
        )}
      </div>

      {/* Phone: secondary sections as labelled shortcuts (the tab bar holds max 5). */}
      <div className="-mt-2 mb-5 flex flex-wrap gap-2 md:hidden">
        {(ctx.role === 'admin' || ctx.role === 'auditor') && ( // the others have it in the tab bar
          <Link href={`/${org}/tasks`}
            className="press inline-flex h-9 items-center gap-1.5 rounded-full border border-zinc-800 bg-zinc-900/60 px-3.5 text-[13px] font-medium text-zinc-200">
            <ListChecks className="h-3.5 w-3.5 text-indigo-300" /> Sprawy
          </Link>
        )}
        <Link href={`/${org}/proposals`}
          className="press inline-flex h-9 items-center gap-1.5 rounded-full border border-zinc-800 bg-zinc-900/60 px-3.5 text-[13px] font-medium text-zinc-200">
          <FilePen className="h-3.5 w-3.5 text-indigo-300" /> Projekty
        </Link>
        <Link href={`/${org}/polls`}
          className="press inline-flex h-9 items-center gap-1.5 rounded-full border border-zinc-800 bg-zinc-900/60 px-3.5 text-[13px] font-medium text-zinc-200">
          <Vote className="h-3.5 w-3.5 text-indigo-300" /> Ankiety
        </Link>
        <Link href={`/${org}/stats`}
          className="press inline-flex h-9 items-center gap-1.5 rounded-full border border-zinc-800 bg-zinc-900/60 px-3.5 text-[13px] font-medium text-zinc-200">
          <BarChart3 className="h-3.5 w-3.5 text-indigo-300" /> Frekwencja
        </Link>
        {ctx.org.portal_sections.includes('petitions') && (ctx.role === 'admin' || ctx.role === 'chair') && (
          <Link href={`/${org}/petitions`}
            className="press inline-flex h-9 items-center gap-1.5 rounded-full border border-zinc-800 bg-zinc-900/60 px-3.5 text-[13px] font-medium text-zinc-200">
            <Megaphone className="h-3.5 w-3.5 text-indigo-300" /> Petycje
          </Link>
        )}
      </div>

      <div className="mb-5 empty:hidden"><NotificationNudge /></div>

      {openPolls.length > 0 && (
        <Link href={`/${org}/polls`}
          className="press mb-6 flex items-center gap-3 rounded-2xl border border-indigo-800/60 bg-indigo-950/25 px-4 py-3.5 hover:bg-indigo-950/40">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-indigo-600 text-white"><Vote className="h-5 w-5" /></span>
          <div className="min-w-0 flex-1">
            <div className="text-[15px] font-medium text-zinc-100">
              {openPolls.length === 1 ? 'Trwa ankieta' : `Trwają ankiety: ${openPolls.length}`}
            </div>
            <div className="truncate text-[13px] text-zinc-400">{openPolls[0].title}</div>
          </div>
          <ChevronRight className="h-4 w-4 shrink-0 text-zinc-500" aria-hidden />
        </Link>
      )}

      {next && (
        <NextSitting org={org} session={next} voters={voters} required={requiredSeats(organ?.total_seats ?? voters.length, organ)}
          rsvps={(rsvps as SessionRsvp[] | null) ?? []} myMandateId={ctx.mandateId} canManage={canCreate || next.chaired_by === user?.id} />
      )}

      {!sessions.length ? (
        <div className="rounded-2xl border border-dashed border-zinc-800 px-6 py-12 text-center">
          <EmptyIcon icon={CalendarPlus} />
          <p className="mt-3 text-[15px] text-zinc-300">Brak posiedzeń</p>
          <p className="mt-1 text-[13px] text-zinc-500">
            {canCreate ? 'Zaplanuj pierwsze, radni zobaczą porządek obrad.' : 'Gdy prowadzący zaplanuje posiedzenie, pojawi się tutaj.'}
          </p>
          {canCreate && (
            <Link href={`/${org}/sessions/new`}
              className="press mt-4 inline-flex h-10 items-center rounded-xl bg-indigo-600 px-4 text-sm font-semibold text-white">
              Utwórz posiedzenie
            </Link>
          )}
        </div>
      ) : (
        <div className="space-y-8">
          {upcoming.some((s) => s !== next) && (
            <Group title={next ? 'Później' : 'Nadchodzące'}>
              {upcoming.filter((s) => s !== next).map((s) => <SessionRow key={s.id} s={s} org={org} />)}
            </Group>
          )}
          {past.length > 0 && (
            <Group title="Minione">
              {past.map((s) => <SessionRow key={s.id} s={s} org={org} />)}
            </Group>
          )}
        </div>
      )}
    </div>
  );
}

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section>
      <h2 className="mb-2.5 text-[13px] font-medium uppercase tracking-wide text-zinc-500">{title}</h2>
      <div className="space-y-2">{children}</div>
    </section>
  );
}

function SessionRow({ s, org }: { s: Session; org: string }) {
  const planned = s.kind === 'circular' && s.status === 'in_progress' && !s.opened_at; // opens by itself (migration 069)
  const status = STATUS_CONFIG[planned ? 'scheduled' : s.status];
  const date = new Date(s.scheduled_at);
  const circular = s.kind === 'circular';
  const live = s.status === 'in_progress' && !planned;
  const rel = isUpcoming(s) ? plRelativeDay(date) : null;

  return (
    <Link
      href={circular ? `/${org}/circular/${s.id}` : live ? `/${org}/sessions/${s.id}/live` : `/${org}/sessions/${s.id}`}
      className={clsx(
        'press group flex items-center gap-4 rounded-2xl border px-4 py-3.5 sm:px-5 sm:py-4',
        live
          ? 'border-emerald-700/70 bg-emerald-950/25 hover:border-emerald-600'
          : 'border-zinc-800 bg-zinc-900/50 hover:border-zinc-700 hover:bg-zinc-900'
      )}
    >
      {/* Date block */}
      <div className={clsx('flex h-12 w-12 shrink-0 flex-col items-center justify-center rounded-xl',
        live ? 'bg-emerald-900/40' : 'bg-zinc-800/70')}>
        <span className={clsx('text-[17px] font-semibold leading-none tabular-nums', live ? 'text-emerald-200' : 'text-zinc-100')}>
          {plDay(date)}
        </span>
        <span className="mt-1 text-[10px] font-medium uppercase leading-none tracking-wide text-zinc-500">{plMonthShort(date)}</span>
      </div>

      {/* Info */}
      <div className="min-w-0 flex-1">
        <div className={clsx('truncate text-[15px] font-medium', s.status === 'cancelled' ? 'text-zinc-400 line-through' : 'text-zinc-100')}>{s.title}</div>
        <div className="mt-0.5 flex items-center gap-1 truncate text-[13px] text-zinc-500">
          <span className="sm:hidden">{rel ?? plWeekdayShort(date)}, {plTime(date)}</span>
          <span className="hidden sm:inline">{plLong(date)}</span>
          {s.location && (
            <>
              <span aria-hidden>·</span>
              <MapPin className="h-3 w-3 shrink-0" aria-hidden />
              <span className="truncate">{s.location}</span>
            </>
          )}
        </div>
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          <span className={clsx('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium', status.color)}>
            {live && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />}
            {status.label}
          </span>
          {!!s.trial_seats && (
            <span className="rounded-full bg-sky-900/40 px-2 py-0.5 text-[11px] font-medium text-sky-300">Próba</span>
          )}
          {circular && (
            <span className="rounded-full bg-indigo-900/40 px-2 py-0.5 text-[11px] font-medium text-indigo-300">Obiegowe</span>
          )}
          {!circular && s.session_type === 'extraordinary' && (
            <span className="rounded-full border border-amber-800/80 px-2 py-0.5 text-[11px] text-amber-400">Nadzwyczajne</span>
          )}
        </div>
      </div>

      <ChevronRight className="h-4 w-4 shrink-0 text-zinc-600 transition-transform group-hover:translate-x-0.5" aria-hidden />
    </Link>
  );
}
