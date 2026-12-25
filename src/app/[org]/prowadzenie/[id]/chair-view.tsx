'use client';

import { useState } from 'react';
import Link from 'next/link';
import { clsx } from 'clsx';
import { Check, ChevronDown, ChevronLeft, MonitorUp, Square } from 'lucide-react';
import { ActiveVote } from '@/components/session/active-vote';
import { ItemAmendments } from '@/components/session/amendments';
import { useCountdown } from '@/components/session/break-banner';
import { Discussion } from '@/components/session/discussion';
import { ElectionOpener } from '@/components/session/election';
import { missingToQuorum } from '@/components/session/hall';
import { ItemVotes } from '@/components/session/item-votes';
import { RollCall } from '@/components/session/roll-call';
import { StartSessionButtonClient } from '@/components/session/start-session-button';
import { ClosedVoteCard, PendingAnnouncement } from '@/components/session/vote-result';
import { Skeleton } from '@/components/ui/skeleton';
import { endSpeech, giveFloor, requestLabel } from '@/lib/floor';
import { needsVote, nextStep, type Step } from '@/lib/next-step';
import { isVotingRole } from '@/lib/roles';
import { createClient } from '@/lib/supabase/client';
import { useAmendments } from '@/lib/use-amendments';
import { useChair, useSessionAuditor } from '@/lib/use-chair';
import { useLiveSession } from '@/lib/use-live-session';
import { useWakeLock } from '@/lib/use-wake-lock';
import type { AgendaItem, FloorRequest } from '@/types/database';

const big = 'press flex h-14 w-full items-center justify-center gap-2 rounded-xl px-5 text-[17px] font-semibold text-white disabled:opacity-50';
const main = `${big} bg-indigo-600 hover:bg-indigo-500`;
const quiet = 'press inline-flex h-10 items-center gap-1.5 rounded-xl border border-zinc-700 px-3.5 text-[14px] font-medium text-zinc-200 hover:border-zinc-500 disabled:opacity-50';
const who = (r: FloorRequest) => r.mandate?.profile?.full_name ?? '-';
const approved = (item: AgendaItem) => (item.approval_status ?? 'approved') === 'approved';
const stepKey = (s: Step) => s.kind + ('item' in s ? s.item.id : 'request' in s ? s.request.id : 'vote' in s ? s.vote.id : '');

export function ChairView({ org, sessionId }: { org: string; sessionId: string }) {
  const supabase = createClient();
  const data = useLiveSession(sessionId);
  const { loading, offline, session, agendaItems, attendance, activeVote, closedVotes, myMandate, quorum, presentCount, roster, floorRequests, refetch } = data;
  const { amendments, reload } = useAmendments(sessionId, () => void refetch());
  const chair = useChair(sessionId, data, reload);
  const { busy, once, isChair } = chair;
  const isAuditor = useSessionAuditor(sessionId, closedVotes.filter((v) => !v.results_announced_at).length);
  const breakLeft = useCountdown(session?.on_break_until ?? null);
  const [rollCall, setRollCall] = useState(false);
  useWakeLock(session?.status === 'in_progress');

  if (loading) {
    return (
      <main role="status" aria-label="Ładowanie posiedzenia" className="mx-auto max-w-6xl space-y-4 p-4 sm:p-6">
        <Skeleton className="h-12 w-2/3" />
        <Skeleton className="h-56 w-full rounded-2xl" />
      </main>
    );
  }
  if (!session || !isChair) {
    return (
      <main className="mx-auto max-w-lg px-6 py-20 text-center">
        <p className="text-[17px] text-zinc-200">
          {session ? 'Ten ekran jest dla osoby prowadzącej obrady.' : offline ? 'Brak połączenia. Ponawiamy próbę.' : 'Nie ma takiego posiedzenia.'}
        </p>
        <Link href={session ? `/${org}/sessions/${sessionId}/live` : `/${org}/sessions`} className={clsx(quiet, 'mt-5')}>
          {session ? 'Przejdź do obrad' : 'Wróć do posiedzeń'}
        </Link>
      </main>
    );
  }

  const live = session.status === 'in_progress';
  const step = nextStep({ session, items: agendaItems, activeVote, closedVotes, floorRequests, amendments, hasQuorum: quorum?.has_quorum ?? false, onBreak: !!breakLeft });
  const current = agendaItems.find((i) => i.status === 'in_progress') ?? null;
  const no = (item: AgendaItem) => agendaItems.indexOf(item) + 1;
  const missing = missingToQuorum(presentCount, quorum?.required);
  // The last result stays on the screen as long as its item does, to be read out.
  const last = closedVotes.find((v) => v.results_announced_at && v.vote_kind !== 'election');
  const showLast = !!last && !activeVote && live && (step.kind === 'decide' || (!!current && last.agenda_item_id === current.id));
  const showRollCall = live && (rollCall || step.kind === 'quorum');

  const renderStep = () => {
    switch (step.kind) {
      case 'start': return (
        <Say title="Otwórz posiedzenie" hint="Radni zobaczą obrady na telefonach, a rzutnik przełączy się sam.">
          <StartSessionButtonClient sessionId={sessionId} org={org} stay={() => void refetch()} waitingForKr={agendaItems.filter((i) => !approved(i)).length} />
        </Say>
      );
      case 'over': return (
        <Say title={session.status === 'cancelled' ? 'Posiedzenie odwołane' : 'Posiedzenie zakończone'}>
          {session.status !== 'cancelled' && <Link href={`/${org}/sessions/${sessionId}/protocol`} className={main}>Przejdź do protokołu</Link>}
        </Say>
      );
      case 'vote': return <Say title="Trwa głosowanie" hint="Zakończysz je poniżej." />;
      case 'decide': return <Say title="Remis" hint={myMandate?.role === 'chair' ? 'Rozstrzygasz głosem poniżej.' : 'Rozstrzyga przewodniczący.'} />;
      case 'break': return <Say title={`Przerwa: ${breakLeft}`} hint="Możesz ją skrócić w części „Dyskusja”." />;
      case 'quorum': {
        const first = agendaItems.find((i) => i.status === 'pending' && approved(i));
        return (
          <Say title="Sprawdź obecność" hint={missing ?? undefined}>
            {first && <button className={quiet} disabled={busy} onClick={once(() => chair.setItemStatus(first, 'in_progress'))}>Zacznij mimo to</button>}
          </Say>
        );
      }
      case 'motion': return <Say title={`${requestLabel(step.request)}: ${who(step.request)}`} hint="Przyjmij wniosek, odrzuć go albo poddaj pod głosowanie w części „Dyskusja”." />;
      case 'speaking': return (
        <Say title={`Głos ma ${who(step.request)}`}>
          <button className={main} disabled={busy} onClick={once(async () => { if (await endSpeech(supabase, step.request.id)) await refetch(); })}>Zakończ wypowiedź</button>
        </Say>
      );
      case 'floor': return (
        <Say title={`Do głosu: ${who(step.request)}`} hint={requestLabel(step.request)}>
          <button className={main} disabled={busy} onClick={once(async () => { if (await giveFloor(supabase, sessionId, step.request.id)) await refetch(); })}>Udziel głosu</button>
        </Say>
      );
      case 'amendments': return (
        <Say title="Najpierw poprawki" hint="Rozstrzygnij je przed głosowaniem nad całością.">
          <ItemAmendments item={step.item} text={step.item.description} amendments={amendments} votes={closedVotes} canManage open
            onOpenVote={busy ? undefined : (a, t) => void once(() => chair.openAmendmentVote(step.item, a, t))()} onChanged={() => void reload()} />
        </Say>
      );
      case 'ballot': return (
        <Say title={step.item.item_type === 'election' ? 'Otwórz wybory' : 'Otwórz głosowanie'} hint={step.item.vote_question ?? undefined}>
          {missing && <p className="mb-3 text-[14px] font-medium text-amber-300">{missing}. Bez kworum wynik nie będzie ważny.</p>}
          {step.item.item_type === 'election' ? <ElectionOpener sessionId={sessionId} item={step.item} onOpened={() => void refetch()} /> : (
            <div className="grid gap-2.5 sm:auto-cols-fr sm:grid-flow-col">
              {(['open', 'secret'] as const).filter((t) => (step.item.vote_type ?? t) === t).map((t) => (
                <button key={t} disabled={busy} className={t === 'open' || step.item.vote_type ? main : `${big} bg-zinc-700 hover:bg-zinc-600`}
                  onClick={once(() => chair.openVote(step.item, t, step.item.item_type === 'opinion' ? 'opinion' : 'motion'))}>
                  {step.item.item_type === 'opinion' ? 'Opiniuj' : 'Głosuj'} {t === 'open' ? 'jawnie' : 'tajnie'}
                </button>
              ))}
            </div>
          )}
        </Say>
      );
      case 'item': return (
        <Say title={`${no(step.item)}. ${step.item.title}`} hint={needsVote(step.item) ? 'W tym punkcie będzie głosowanie.' : undefined}>
          <button className={main} disabled={busy} onClick={once(() => chair.setItemStatus(step.item, 'in_progress'))}>{current ? 'Przejdź do tego punktu' : 'Rozpocznij ten punkt'}</button>
        </Say>
      );
      case 'await': return <Say title="Poczekaj na wyniki" hint="Komisja Skrutacyjna musi je ogłosić, zanim zamkniesz posiedzenie." />;
      case 'close': return (
        <Say title="To już wszystko" hint="Porządek obrad jest wyczerpany.">
          <button className={`${big} bg-emerald-600 hover:bg-emerald-500`} disabled={busy} onClick={once(chair.closeSession)}>Zamknij posiedzenie</button>
        </Say>
      );
    }
  };

  return (
    <main className="mx-auto max-w-6xl px-4 pb-10 pt-4 sm:px-6">
      <header className="mb-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
        <div className="min-w-0">
          <Link href={`/${org}/sessions/${sessionId}${live ? '/live' : ''}`} className="press -ml-1.5 inline-flex h-8 items-center gap-0.5 rounded-xl pr-2 text-[14px] text-indigo-300">
            <ChevronLeft className="h-4 w-4" /> Pełny widok
          </Link>
          <h1 className="text-[18px] font-semibold leading-snug tracking-tight text-zinc-50 [overflow-wrap:anywhere]">{session.title}</h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {live && (
            <button onClick={() => setRollCall((v) => !v)} aria-expanded={showRollCall}
              className={clsx('press inline-flex h-10 items-center gap-1.5 rounded-xl px-3.5 text-[14px] font-medium tabular-nums',
                quorum?.has_quorum ? 'bg-emerald-900/50 text-emerald-300' : 'bg-red-900/50 text-red-300')}>
              Obecni {presentCount} z {quorum?.total_seats ?? '?'} · {quorum?.has_quorum ? 'kworum' : 'brak kworum'}
              <ChevronDown className={clsx('h-4 w-4 transition-transform', showRollCall && 'rotate-180')} />
            </button>
          )}
          <Link href={`/${org}/projector/${sessionId}`} target="_blank" className={quiet}><MonitorUp className="h-4 w-4" /> Rzutnik</Link>
        </div>
      </header>

      {offline && (
        <p role="status" className="mb-4 rounded-2xl border border-amber-800/60 bg-amber-950/20 px-4 py-3 text-[14px] text-amber-200">
          Brak połączenia. To, co widzisz, może być nieaktualne. Ponawiamy próbę.
        </p>
      )}

      <div className="grid items-start gap-5 md:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="space-y-4">
          <section aria-label="Następny krok" className="rounded-2xl border border-indigo-700/70 bg-indigo-950/25 p-5 sm:p-6">
            {current && live && (
              <p className="mb-4 text-[14px] text-zinc-400 [overflow-wrap:anywhere]">
                Teraz: <span className="font-medium text-zinc-200">{no(current)}. {current.title}</span>
              </p>
            )}
            {/* Keyed: a new step slides in, so the change is noticed. */}
            <div key={stepKey(step)} className="rise">{renderStep()}</div>
          </section>

          <ActiveVote live={data} isChair onClose={once(chair.closeVote)} closing={busy} />
          {!activeVote && closedVotes.filter((v) => !v.results_announced_at).map((v) => <PendingAnnouncement key={v.id} vote={v} isAuditor={isAuditor} />)}
          {showLast && <ClosedVoteCard vote={step.kind === 'decide' ? step.vote : last} eligible={quorum?.total_seats ?? presentCount} canDecide={myMandate?.role === 'chair'} />}
          {showRollCall && <RollCall sessionId={sessionId} roster={roster.filter((m) => isVotingRole(m.role))} attendance={attendance} mode={session.attendance_mode} />}
        </div>

        <div className="space-y-6">
          {live && (
            <Discussion sessionId={sessionId} session={session} floorRequests={floorRequests} myMandate={myMandate} isChair
              canOpenVote={!activeVote} onChanged={() => void refetch()} />
          )}
          <section aria-label="Porządek obrad">
            <h2 className="mb-2.5 text-[13px] font-medium uppercase tracking-wide text-zinc-500">Porządek obrad</h2>
            <ol className="overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-900/50">
              {agendaItems.map((item) => (
                <li key={item.id} aria-current={item === current ? 'step' : undefined}
                  className={clsx('border-t border-zinc-800/80 px-4 py-3 first:border-t-0', item === current && 'bg-indigo-950/40')}>
                  <div className="flex items-center gap-3">
                    <span className={clsx('flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[12px] font-semibold tabular-nums',
                      item.status === 'completed' ? 'bg-emerald-900/50 text-emerald-300' : item === current ? 'bg-indigo-600 text-white' : 'bg-zinc-800 text-zinc-400')}>
                      {item.status === 'completed' ? <Check className="h-3.5 w-3.5" strokeWidth={3} aria-label="Zakończony" /> : no(item)}
                    </span>
                    <span className={clsx('min-w-0 flex-1 text-[15px] leading-snug [overflow-wrap:anywhere]', item.status === 'completed' ? 'text-zinc-500' : 'text-zinc-200')}>
                      {item.title}
                      {!approved(item) && (
                        <span className="mt-0.5 block text-[12px] font-medium text-amber-300">{item.approval_status === 'rejected' ? 'Odrzucony przez KR' : 'Czeka na akceptację KR'}</span>
                      )}
                    </span>
                    {live && !activeVote && approved(item) && item !== current && item.status !== 'completed' && (
                      <button onClick={once(() => chair.setItemStatus(item, 'in_progress'))} disabled={busy}
                        aria-label={`Przejdź do punktu ${no(item)}`}
                        className="press h-9 shrink-0 rounded-xl border border-zinc-700 px-3 text-[13px] font-medium text-zinc-300 hover:border-zinc-500 disabled:opacity-50">
                        Przejdź
                      </button>
                    )}
                  </div>
                  <ItemVotes votes={closedVotes.filter((v) => v.agenda_item_id === item.id)}
                    runoff={live && !activeVote && item.status !== 'completed' ? { sessionId, item } : undefined} />
                </li>
              ))}
              {!agendaItems.length && <li className="px-4 py-6 text-center text-[14px] text-zinc-500">Porządek obrad jest pusty.</li>}
            </ol>
            {live && step.kind !== 'close' && (
              <button onClick={once(chair.closeSession)} disabled={busy || !!activeVote} className={clsx(quiet, 'mt-3')}>
                <Square className="h-3.5 w-3.5" /> Zamknij posiedzenie
              </button>
            )}
          </section>
        </div>
      </div>
    </main>
  );
}

function Say({ title, hint, children }: { title: string; hint?: string; children?: React.ReactNode }) {
  return (
    <>
      <h2 className="text-[24px] font-semibold leading-tight tracking-tight text-zinc-50 [overflow-wrap:anywhere] sm:text-[28px]">{title}</h2>
      {hint && <p className="mt-1.5 text-[15px] leading-snug text-zinc-400 [overflow-wrap:anywhere]">{hint}</p>}
      {children && <div className="mt-5">{children}</div>}
    </>
  );
}
