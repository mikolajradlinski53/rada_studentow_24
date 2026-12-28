'use client';

import { useState, useEffect, useRef } from 'react';
import Link from 'next/link';
import { createClient } from '@/lib/supabase/client';
import { clsx } from 'clsx';
import { useLiveSession } from '@/lib/use-live-session';
import { RESULT_TONE, resultLabel } from '@/components/session/tally';
import { Discussion } from '@/components/session/discussion';
import { RollCall } from '@/components/session/roll-call';
import { ElectionOpener, ElectionResultRow } from '@/components/session/election';
import { Transmission } from '@/components/session/transmission';
import { ActiveVote } from '@/components/session/active-vote';
import { ItemVotes } from '@/components/session/item-votes';
import { PaperVote } from '@/components/session/paper-vote';
import { AgendaMaterials } from '@/components/session/agenda-materials';
import { ItemAmendments } from '@/components/session/amendments';
import { AttendanceHall, missingToQuorum } from '@/components/session/hall';
import { useAmendments } from '@/lib/use-amendments';
import { AgendaComments } from '@/components/session/agenda-comments';
import { NotificationNudge } from '@/components/pwa/notification-toggle';
import { Skeleton } from '@/components/ui/skeleton';
import { ClosedVoteCard, NamedBreakdownToggle, PendingAnnouncement } from '@/components/session/vote-result';
import { Check, Gavel, MonitorUp, ScrollText, ShieldCheck, Square, X } from 'lucide-react';
import { ScrutinyCommittee } from '@/components/session/scrutiny-committee';
import { useWakeLock } from '@/lib/use-wake-lock';
import { useChair, useSessionAuditor } from '@/lib/use-chair';
import { isVotingRole } from '@/lib/roles';
import { failed } from '@/lib/notify';
import type { Vote } from '@/types/database';

export default function LiveSessionPage({ params }: { params: Promise<{ org: string; id: string }> }) {
  const [org, setOrg] = useState('');
  const [sessionId, setSessionId] = useState('');
  const supabase = createClient();

  useEffect(() => {
    params.then((p) => { setOrg(p.org); setSessionId(p.id); });
  }, [params]);

  const data = useLiveSession(sessionId);
  const {
    loading, offline, session, agendaItems, attendance, activeVote, closedVotes,
    myMandate, quorum, presentCount, roster, floorRequests, refetch,
  } = data;
  const { amendments, reload: reloadAmendments } = useAmendments(sessionId, () => void refetch());
  const { busy, once, isChair, setItemStatus, openVote, openAmendmentVote, closeVote, closeSession } = useChair(sessionId, data, reloadAmendments);
  const [dismissedId, setDismissedId] = useState<string | null>(null);

  const pendingCount = closedVotes.filter((v) => !v.results_announced_at).length;
  const isAuditor = useSessionAuditor(sessionId, pendingCount);

  // Keep the screen on for the whole sitting — a locked phone misses votes.
  useWakeLock(session?.status === 'in_progress');

  // A vote just opened (realtime): buzz the phone and bring the ballot into view.
  const voteCardRef = useRef<HTMLDivElement>(null);
  const lastVoteId = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (loading) return;
    const id = activeVote?.id ?? null;
    if (lastVoteId.current !== undefined && id && id !== lastVoteId.current) {
      navigator.vibrate?.([80, 40, 80]);
      voteCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    lastVoteId.current = id;
  }, [activeVote?.id, loading]);

  // Follow the chair: when a new agenda item starts, bring it into view on every
  // phone/computer (unless a ballot is open - that card has priority).
  const itemRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const currentItemId = agendaItems.find((i) => i.status === 'in_progress')?.id ?? null;
  const lastItemId = useRef<string | null | undefined>(undefined);
  const hasActiveVote = !!activeVote;
  useEffect(() => {
    if (loading) return;
    if (lastItemId.current !== undefined && currentItemId && currentItemId !== lastItemId.current && !hasActiveVote) {
      navigator.vibrate?.(30);
      itemRefs.current[currentItemId]?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    lastItemId.current = currentItemId;
  }, [currentItemId, loading, hasActiveVote]);

  // === ACTIONS ===
  const checkIn = async () => {
    if (!myMandate) return;
    const { error } = await supabase.from('attendance').upsert(
      { session_id: sessionId, mandate_id: myMandate.id, status: 'present', checked_in_at: new Date().toISOString() },
      { onConflict: 'session_id,mandate_id' }
    );
    if (failed(error, 'Nie udało się potwierdzić obecności.')) return;
    void refetch(); // own action: show it now, don't wait for the realtime round
  };

  // === RENDER ===
  if (loading) {
    return (
      <div role="status" aria-label="Ładowanie posiedzenia" className="space-y-6">
        <Skeleton className="h-7 w-2/3" />
        <Skeleton className="h-24 w-full rounded-xl" />
        <Skeleton className="h-64 w-full rounded-xl" />
        <div className="space-y-1.5">
          {[0, 1, 2].map((i) => <Skeleton key={i} className="h-12 w-full rounded-lg" />)}
        </div>
      </div>
    );
  }
  if (!session) {
    return (
      <div role="alert" className="rounded-2xl border border-dashed border-zinc-800 px-6 py-12 text-center">
        <p className="text-[15px] text-zinc-300">{offline ? 'Brak połączenia' : 'Nie ma takiego posiedzenia'}</p>
        {offline && (
          <>
            <p className="mt-1 text-[13px] text-zinc-500">Ponawiamy próbę. Możesz też spróbować od razu.</p>
            <button onClick={() => void refetch()} className="press mt-4 h-10 rounded-xl bg-indigo-600 px-4 text-sm font-semibold text-white">Spróbuj ponownie</button>
          </>
        )}
      </div>
    );
  }
  const live = session.status === 'in_progress';

  const myAttendance = attendance.find((a) => a.mandate_id === myMandate?.id);
  const isCheckedIn = myAttendance?.status === 'present' || myAttendance?.status === 'late';
  // KR, protokolant, admin take part without a vote (migration 032).
  const canVote = isVotingRole(myMandate?.role);
  const eligible = quorum?.total_seats ?? presentCount;

  // Ended but not yet announced by the committee (migrations 039/044) vs announced results.
  const pendingVotes = closedVotes.filter((v) => !v.results_announced_at);
  const lastMotion = closedVotes.find((v) => v.vote_kind !== 'election' && !!v.results_announced_at) ?? null;
  const currentItem = agendaItems.find((i) => i.status === 'in_progress') ?? null;
  const presentVoters = attendance
    .filter((a) => (a.status === 'present' || a.status === 'late') && isVotingRole(a.mandate?.role))
    .map((a) => ({ id: a.mandate_id, name: a.mandate.profile?.full_name ?? '-' }))
    .sort((a, b) => a.name.localeCompare(b.name, 'pl'));
  const currentIdx = currentItem ? agendaItems.indexOf(currentItem) : -1;

  return (
    <div className="space-y-6">
      {offline && (
        <p role="status" className="rounded-2xl border border-amber-800/60 bg-amber-950/20 px-4 py-3 text-[14px] text-amber-200">
          Brak połączenia. To, co widzisz, może być nieaktualne. Ponawiamy próbę.
        </p>
      )}
      {/* Header: full title on top, actions below (never squeezed side by side on a phone) */}
      <div>
        {session.status === 'in_progress' ? (
          <div className="flex items-center gap-2 text-[12px] font-semibold uppercase tracking-wide text-emerald-400">
            <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-emerald-500" /> Posiedzenie trwa
          </div>
        ) : (
          <div className="text-[12px] font-semibold uppercase tracking-wide text-zinc-500">
            {session.status === 'draft' || session.status === 'scheduled' ? 'Przed rozpoczęciem' : session.status === 'cancelled' ? 'Posiedzenie odwołane' : 'Posiedzenie zakończone'}
          </div>
        )}
        <h1 className="mt-1.5 text-[20px] font-semibold leading-snug tracking-tight text-zinc-50 [overflow-wrap:anywhere]">{session.title}</h1>
        <div className="mt-3 flex flex-wrap gap-2">
          <Link
            href={`/${org}/projector/${sessionId}`}
            target="_blank"
            className="press inline-flex h-10 items-center gap-1.5 rounded-xl border border-zinc-700 px-3.5 text-[14px] font-medium text-zinc-200 hover:border-zinc-500"
          >
            <MonitorUp className="h-4 w-4" /> Widok rzutnika
          </Link>
          {isChair && live && (
            <Link href={`/${org}/prowadzenie/${sessionId}`}
              className="press inline-flex h-10 items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 text-[14px] font-semibold text-white hover:bg-indigo-500">
              <Gavel className="h-4 w-4" /> Tryb prowadzącego
            </Link>
          )}
          {(isChair || myMandate?.role === 'secretary') && (
            <Link href={`/${org}/sessions/${sessionId}/protocol`} target="_blank"
              className="press inline-flex h-10 items-center gap-1.5 rounded-xl border border-zinc-700 px-3.5 text-[14px] font-medium text-zinc-200 hover:border-zinc-500">
              <ScrollText className="h-4 w-4" /> Notatki do protokołu
            </Link>
          )}
          {isAuditor && (
            <Link href={`/${org}/komisja/${sessionId}`}
              className="press inline-flex h-10 items-center gap-1.5 rounded-xl border border-amber-700/70 px-3.5 text-[14px] font-medium text-amber-200 hover:bg-amber-900/20">
              <ShieldCheck className="h-4 w-4" /> Panel komisji
            </Link>
          )}
          {isChair && session.status === 'in_progress' && (
            <button
              onClick={once(closeSession)} disabled={busy}
              className="press disabled:opacity-50 inline-flex h-10 items-center gap-1.5 rounded-xl border border-zinc-700 px-3.5 text-[14px] font-medium text-zinc-300 hover:border-red-800 hover:text-red-400"
            >
              <Square className="h-3.5 w-3.5" /> Zamknij posiedzenie
            </button>
          )}
        </div>
      </div>

      <div className="empty:hidden"><NotificationNudge /></div>

      {/* Quorum meter */}
      <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-4">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <div className="flex items-center gap-3">
            <span className="text-sm text-zinc-400">Obecność</span>
            <span className={clsx('rounded-full px-2.5 py-0.5 text-xs font-medium',
              quorum?.has_quorum ? 'bg-emerald-900/50 text-emerald-300' : 'bg-red-900/50 text-red-300')}>
              {quorum?.has_quorum ? 'Kworum' : 'Brak kworum'}
            </span>
          </div>
          <span className="text-sm tabular-nums text-zinc-400">
            {presentCount} / {quorum?.total_seats ?? '?'} · min. {quorum?.required ?? '?'}
          </span>
        </div>
        {/* The hall; just a bar while a vote is open, so the ballot stays high on the screen. */}
        {!activeVote && (
          <div className="mt-3">
            <AttendanceHall roster={roster} attendance={attendance} total={quorum?.total_seats ?? 0} letters className="mx-auto max-w-80" />
            {live && missingToQuorum(presentCount, quorum?.required) && (
              <p className="mt-3 text-center text-[14px] font-medium text-amber-300">{missingToQuorum(presentCount, quorum?.required)}</p>
            )}
          </div>
        )}
        {activeVote && <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-800">
          <div
            className={clsx('h-full rounded-full transition-all duration-500',
              quorum?.has_quorum ? 'bg-emerald-500' : 'bg-red-500')}
            style={{ width: `${Math.min(100, Math.round((presentCount / (quorum?.total_seats || 1)) * 100))}%` }}
          />
        </div>}

        {/* Only councillors check in; chair, protokolant, KR, admin aren't on the list. */}
        {live && canVote && !isCheckedIn && session.attendance_mode === 'self' && (
          <button onClick={once(checkIn)} disabled={busy}
            className="disabled:opacity-60 mt-3 w-full rounded-xl bg-emerald-600 py-3.5 text-base font-semibold text-white shadow-lg shadow-emerald-900/30 transition-transform hover:bg-emerald-500 active:scale-[0.98]">
            Potwierdź obecność
          </button>
        )}
        {canVote && !isCheckedIn && session.attendance_mode === 'chair' && (
          <div className="mt-2 text-xs text-zinc-500">Obecność potwierdza prowadzący.</div>
        )}
        {myMandate && !canVote && (
          <div className="mt-2 text-xs text-zinc-500">
            {myMandate.role === 'chair'
              ? 'Prowadzisz obrady bez głosu; przy remisie rozstrzygasz głosowanie.'
              : 'Uczestniczysz bez prawa głosu.'}
          </div>
        )}
        {isCheckedIn && (
          <div className="mt-2.5 flex items-center gap-1.5 text-[13px] text-emerald-400">
            <Check className="h-3.5 w-3.5" strokeWidth={3} /> Jesteś obecny/a
          </div>
        )}
      </div>

      {/* Current agenda item, follows the chair; tap to jump to it */}
      {currentItem && !activeVote && (
        <button onClick={() => itemRefs.current[currentItem.id]?.scrollIntoView({ behavior: 'smooth', block: 'center' })}
          className="press sticky top-2 z-10 flex w-full items-center gap-2.5 rounded-2xl border border-indigo-600 bg-indigo-950/90 px-4 py-3 text-left shadow-lg backdrop-blur">
          <span className="shrink-0 rounded-full bg-indigo-600 px-2 py-0.5 text-[11px] font-semibold text-white">Teraz</span>
          <span className="min-w-0 truncate text-[15px] font-medium text-zinc-100">{currentIdx + 1}. {currentItem.title}</span>
        </button>
      )}

      {/* Active vote — right under attendance, the one thing a member is here for */}
      <div ref={voteCardRef} className="scroll-mt-4 empty:hidden">
        <ActiveVote live={data} isChair={isChair} onClose={once(closeVote)} closing={busy} />
      </div>

      {/* Ended, waiting for the committee to announce (it sees the result + 'Ogłoś wyniki') */}
      {!activeVote && pendingVotes.map((v) => (
        <PendingAnnouncement key={v.id} vote={v} isAuditor={isAuditor} />
      ))}

      {/* Just closed: the numbers, then who voted how (open votes) */}
      {!activeVote && lastMotion && lastMotion.id !== dismissedId && (
        <div>
          <ClosedVoteCard vote={lastMotion} eligible={eligible} canDecide={myMandate?.role === 'chair'} />
          <button onClick={() => setDismissedId(lastMotion.id)}
            className="press mt-2 inline-flex h-9 items-center gap-1 rounded-xl px-2.5 text-[13px] text-zinc-500 hover:bg-zinc-800/50 hover:text-zinc-300">
            <X className="h-3.5 w-3.5" /> Ukryj wynik
          </button>
        </div>
      )}

      {/* Chair roll call */}
      {isChair && (
        <RollCall
          sessionId={sessionId}
          roster={roster.filter((m) => isVotingRole(m.role))}
          attendance={attendance}
          mode={session.attendance_mode}
        />
      )}

      {/* Komisja Skrutacyjna: appointed at the sitting, can change during it */}
      {isChair && (
        <ScrutinyCommittee org={org} sessionId={sessionId} canManage
          members={roster.filter((m) => m.profile?.email).map((m) => ({ name: m.profile.full_name, email: m.profile.email }))} />
      )}

      {/* Transmission (YouTube) */}
      <Transmission org={org} sessionId={sessionId} streamUrl={session.stream_url} isChair={isChair} />

      {/* Discussion / speaker queue + procedural motions */}
      <Discussion
        sessionId={sessionId}
        session={session}
        floorRequests={floorRequests}
        myMandate={myMandate}
        isChair={isChair}
        canOpenVote={isChair && live && !activeVote}
        onChanged={() => void refetch()}
      />

      {/* Agenda */}
      <div>
        <h2 className="text-sm font-medium text-zinc-400 mb-3">Porządek obrad</h2>
        <div className="space-y-1.5">
          {agendaItems.map((item, idx) => (
            <div key={item.id} ref={(el) => { itemRefs.current[item.id] = el; }}
              className={clsx('scroll-mt-20 rounded-2xl border px-4 py-3 transition-colors duration-500',
                item.status === 'in_progress' ? 'border-indigo-600 bg-indigo-950/20'
                  : item.status === 'completed' ? 'border-zinc-800 bg-zinc-900/30 opacity-60'
                  : 'border-zinc-800 bg-zinc-900/50')}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 items-start gap-2">
                  <span className="w-5 shrink-0 pt-px text-xs text-zinc-500">{idx + 1}.</span>
                  <span className="text-sm text-zinc-200">{item.title}{item.vote_question && <span className="mt-0.5 block text-[13px] text-zinc-400">{item.vote_question}</span>}
                    {(item.approval_status ?? 'approved') !== 'approved' && (
                      <span className="mt-1 block text-[12px] font-medium text-amber-300">
                        {item.approval_status === 'rejected' ? 'Odrzucone przez KR' : 'Czeka na akceptację KR'} · radni go nie widzą
                      </span>
                    )}
                  </span>
                  {item.status === 'in_progress' && (
                    <span className="shrink-0 rounded-full bg-indigo-600 px-2 py-0.5 text-[11px] font-medium text-white">Teraz</span>
                  )}
                </div>
                {isChair && session.status === 'in_progress' && !activeVote && item.status !== 'in_progress' && item.status !== 'completed' && (item.approval_status ?? 'approved') === 'approved' && (
                  <button onClick={() => setItemStatus(item, 'in_progress')}
                    className="press h-9 rounded-xl border border-zinc-700 px-3 text-[13px] font-medium text-zinc-300 hover:border-zinc-500">
                    Rozpocznij punkt
                  </button>
                )}
                {isChair && live && !activeVote && item.status === 'in_progress' && (
                  <button onClick={() => setItemStatus(item, 'completed')}
                    className="press h-9 rounded-xl border border-indigo-600 px-3 text-[13px] font-medium text-indigo-300 hover:bg-indigo-900/30">
                    Zakończ punkt
                  </button>
                )}
                {isChair && live && !activeVote && item.status !== 'completed' && (item.approval_status ?? 'approved') === 'approved' && (item.item_type === 'resolution' || item.item_type === 'opinion') && (amendments.some((a) => a.agenda_item_id === item.id && a.status === 'proposed') ? (
                  <span className="pl-7 text-[13px] text-amber-300 sm:pl-0">Najpierw poprawki</span>
                ) : (
                  // Open/secret announced on the agenda -> only that button (migration 037).
                  <div className="flex flex-wrap gap-1.5 pl-7 sm:pl-0">
                    {(['open', 'secret'] as const).filter((t) => !item.vote_type || item.vote_type === t).map((t) => {
                      const opinion = item.item_type === 'opinion';
                      return (
                        <button key={t} onClick={once(() => openVote(item, t, opinion ? 'opinion' : 'motion'))} disabled={busy}
                          className={clsx('press h-9 disabled:opacity-50 rounded-xl px-3 text-[13px] font-medium',
                            t === 'open' ? (opinion ? 'bg-teal-600 text-white hover:bg-teal-500' : 'bg-indigo-600 text-white hover:bg-indigo-500')
                              : item.vote_type ? 'bg-indigo-600 text-white hover:bg-indigo-500' : 'bg-zinc-700 text-zinc-300 hover:bg-zinc-600')}>
                          {opinion ? 'Opiniuj' : 'Głosuj'} {t === 'open' ? 'jawnie' : 'tajnie'}
                        </button>
                      );
                    })}
                    {!closedVotes.some((v) => v.agenda_item_id === item.id && !v.amendment_id && !v.floor_request_id && v.result !== 'no_quorum') && (
                      <PaperVote item={item} present={presentVoters} onSaved={() => void refetch()} />
                    )}
                  </div>
                ))}
                {isChair && live && !activeVote && item.status !== 'completed' && (item.approval_status ?? 'approved') === 'approved' && item.item_type === 'election' && (
                  <ElectionOpener sessionId={sessionId} item={item}
                    onOpened={() => { if (item.status !== 'in_progress') void setItemStatus(item, 'in_progress'); }} />
                )}
              </div>
              <div className="pl-7">
                <ItemAmendments item={item} text={item.description} amendments={amendments} votes={activeVote ? [activeVote, ...closedVotes] : closedVotes}
                  myMandateId={myMandate?.id} canManage={isChair} open={live} showText
                  onOpenVote={isChair && live && !activeVote && !busy && item.status !== 'completed' ? (a, t) => void once(() => openAmendmentVote(item, a, t))() : undefined}
                  onChanged={() => void reloadAmendments()} />
                <AgendaMaterials itemId={item.id} sessionId={sessionId} canEdit={false} />
                <AgendaComments itemId={item.id} myMandateId={myMandate?.id} canModerate={isChair} />
              </div>
              <ItemVotes votes={closedVotes.filter((v) => v.agenda_item_id === item.id)}
                runoff={isChair && !activeVote && session.status === 'in_progress' && item.status !== 'completed' ? { sessionId, item } : undefined} />
            </div>
          ))}
        </div>
      </div>

      <PastVotesSection votes={closedVotes} />
    </div>
  );
}

// All closed votes in session
function PastVotesSection({ votes }: { votes: Vote[] }) {
  if (!votes.length) return null;
  return (
    <div>
      <h2 className="text-sm font-medium text-zinc-400 mb-3">Zakończone głosowania</h2>
      <div className="space-y-1.5">
        {votes.map((v) => !v.results_announced_at ? (
          <div key={v.id} className="flex items-center justify-between gap-3 rounded-2xl border border-zinc-800 bg-zinc-900/50 px-4 py-3">
            <div className="min-w-0 text-sm text-zinc-300">{v.title.replace(/^(Głosowanie|Opinia|Wybory):\s*/i, '')}</div>
            <span className="shrink-0 rounded-full bg-amber-900/50 px-2 py-0.5 text-xs font-medium text-amber-300">Czeka na ogłoszenie</span>
          </div>
        ) : v.vote_kind === 'election' ? (
          <div key={v.id} className="rounded-2xl border border-zinc-800 bg-zinc-900/50 px-4 py-3">
            <div className="flex items-center justify-between">
              <div className="text-sm text-zinc-300">{v.title}</div>
              <span className="rounded-full bg-amber-900/50 px-2 py-0.5 text-xs font-medium text-amber-300">Wybory</span>
            </div>
            <ElectionResultRow vote={v} />
          </div>
        ) : (
          <div key={v.id} className="rounded-2xl border border-zinc-800 bg-zinc-900/50 px-4 py-3">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0 text-sm text-zinc-300">{v.title.replace(/^(Głosowanie|Opinia):\s*/i, '')}</div>
              <div className="flex shrink-0 items-center gap-3">
                <span className="text-xs tabular-nums text-zinc-500">{v.votes_for}-{v.votes_against}-{v.votes_abstain}</span>
                <span className={clsx('rounded-full px-2 py-0.5 text-xs font-medium', RESULT_TONE[v.result ?? 'rejected'])}>
                  {resultLabel(v)}
                </span>
              </div>
            </div>
            {v.vote_type === 'open' && <NamedBreakdownToggle voteId={v.id} opinion={v.vote_kind === 'opinion'} />}
          </div>
        ))}
      </div>
    </div>
  );
}
