'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { clsx } from 'clsx';
import { ShieldCheck } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { electionNote, electionOutcome } from '@/lib/election';
import type { ElectionRule } from '@/types/database';
import { subscribeTopic } from '@/lib/realtime';
import { useWakeLock } from '@/lib/use-wake-lock';
import { failed } from '@/lib/notify';
import { RESULT_TONE, choiceLabels, resultLabel } from '@/components/session/tally';
import type { QuorumInfo, Vote } from '@/types/database';
import { SignOutButton } from './sign-out-button';

type Result = NonNullable<Vote['result']>;
type PendingVote = {
  id: string; title: string; question: string | null; vote_kind: Vote['vote_kind']; vote_type: Vote['vote_type'];
  cast: number; seats: number; election_rule?: ElectionRule;
  result: { votes_for: number; votes_against: number; votes_abstain: number; total_eligible: number; result: Result | null } | null;
  candidates: { id: string; name: string; votes: number }[] | null;
};
type AnnouncedVote = {
  id: string; title: string; vote_kind: Vote['vote_kind']; result: Result | null;
  votes_for: number; votes_against: number; votes_abstain: number; cast: number;
};
type State = {
  session: { id: string; title: string; status: string; org_name: string; org_slug: string };
  quorum: QuorumInfo | null;
  current_item: string | null;
  committee: string[];
  open_vote: { id: string; title: string; question: string | null; vote_kind: Vote['vote_kind']; vote_type: Vote['vote_type']; cast: number } | null;
  pending: PendingVote[];
  announced: AnnouncedVote[];
};

const strip = (t: string) => t.replace(/^(Głosowanie|Opinia|Wybory):\s*/i, '');

/**
 * Komisja Skrutacyjna on the floor: sees each result privately when the chair
 * ends a vote, checks it and announces it to the room (scrutiny_state() and
 * announce_vote_results(), migration 044). Live via the sitting's topic.
 */
export function ScrutinyPanel({ sessionId, email }: { sessionId: string; email: string }) {
  const [state, setState] = useState<State | null>(null);
  const [lost, setLost] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const supabase = createClient();
  const seq = useRef(0);

  const refetch = useCallback(async () => {
    const mine = ++seq.current;
    const { data, error } = await supabase.rpc('scrutiny_state', { p_session_id: sessionId });
    if (mine !== seq.current) return;
    // not_authorized: the sitting ended (committee rights end with it) or I was removed.
    if (error) { if (error.message.includes('not_authorized')) setLost(true); return; }
    setState(data as State);
  }, [supabase, sessionId]);

  useEffect(() => {
    const t = setTimeout(() => { void refetch(); }, 0);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = subscribeTopic(supabase, `session:${sessionId}`, (event) => {
      if (event === 'floor_request' || event === 'vote_candidate') return; // nothing shown here
      clearTimeout(timer);
      timer = setTimeout(() => { void refetch(); }, 300 + Math.random() * 500);
    }, () => { void refetch(); });
    // Safety net if the socket drops (phones sleep): a light poll.
    const poll = setInterval(() => { void refetch(); }, 30_000);
    return () => { clearTimeout(t); clearTimeout(timer); clearInterval(poll); unsubscribe(); };
  }, [supabase, sessionId, refetch]);

  useWakeLock(state?.session.status === 'in_progress');

  const announce = async (v: PendingVote) => {
    if (!confirm(`Ogłosić wyniki: ${strip(v.title)}? Zobaczą je wszyscy, także na rzutniku.`)) return;
    setBusy(v.id);
    const { error } = await supabase.rpc('announce_vote_results', { p_vote_id: v.id });
    setBusy(null);
    if (failed(error, error?.message?.includes('already_announced') ? 'Wyniki zostały już ogłoszone.' : 'Nie udało się ogłosić wyników.')) {
      void refetch();
      return;
    }
    navigator.vibrate?.(40);
    void refetch();
  };

  if (lost) {
    return (
      <Shell email={email}>
        <div className="rounded-2xl border border-zinc-800 bg-zinc-900/50 p-5 text-center">
          <p className="text-[16px] font-medium text-zinc-100">Dostęp komisji wygasł</p>
          <p className="mt-1.5 text-[14px] text-zinc-400">Posiedzenie się zakończyło albo prowadzący zmienił skład komisji. Dziękujemy!</p>
        </div>
      </Shell>
    );
  }
  if (!state) {
    return <Shell email={email}><div role="status" className="py-16 text-center text-[15px] text-zinc-500">Wczytywanie…</div></Shell>;
  }

  const { session, quorum, open_vote: open, pending, announced } = state;
  return (
    <Shell email={email}>
      <div>
        <div className="text-[13px] text-zinc-500">{session.org_name}</div>
        <h1 className="mt-0.5 text-[20px] font-semibold leading-snug tracking-tight text-zinc-50 [overflow-wrap:anywhere]">{session.title}</h1>
        <div className="mt-2 flex flex-wrap items-center gap-2 text-[13px]">
          {session.status === 'in_progress'
            ? <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-900/50 px-2.5 py-0.5 font-medium text-emerald-300"><span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" /> Trwa</span>
            : <span className="rounded-full bg-zinc-800 px-2.5 py-0.5 text-zinc-400">Jeszcze się nie rozpoczęło</span>}
          {quorum && (
            <span className={clsx('rounded-full px-2.5 py-0.5 font-medium', quorum.has_quorum ? 'bg-emerald-900/40 text-emerald-300' : 'bg-red-900/40 text-red-300')}>
              Obecni {quorum.present}/{quorum.total_seats} · {quorum.has_quorum ? 'kworum' : 'brak kworum'}
            </span>
          )}
        </div>
        {state.committee.length > 0 && (
          <p className="mt-2 text-[13px] text-zinc-500">Komisja: {state.committee.join(', ')}</p>
        )}
      </div>

      {state.current_item && !open && (
        <div className="rounded-2xl border border-indigo-600/70 bg-indigo-950/30 px-4 py-3 text-[14px] text-zinc-200">
          <span className="mr-2 rounded-full bg-indigo-600 px-2 py-0.5 text-[11px] font-semibold text-white">Teraz</span>
          {state.current_item}
        </div>
      )}

      {open && (
        <div className="rounded-2xl border border-emerald-700/60 bg-emerald-950/20 p-4">
          <div className="text-[12px] font-semibold uppercase tracking-wide text-emerald-300">
            Trwa {open.vote_kind === 'election' ? 'głosowanie w wyborach' : `głosowanie ${open.vote_type === 'secret' ? 'tajne' : 'jawne'}`}
          </div>
          <p className="mt-1.5 text-[16px] font-semibold leading-snug text-zinc-100 [overflow-wrap:anywhere]">{strip(open.title)}</p>
          {open.question && <p className="mt-1 text-[14px] text-zinc-400">{open.question}</p>}
          <p className="mt-2 text-[14px] tabular-nums text-zinc-300">Oddano głosów: <span className="font-semibold">{open.cast}</span></p>
          <p className="mt-1 text-[13px] text-zinc-500">Wynik zobaczysz tutaj, gdy prowadzący zakończy głosowanie.</p>
        </div>
      )}

      {pending.map((v) => {
        const labels = choiceLabels(v.vote_kind);
        const outcome = electionOutcome(v.candidates ?? [], v.seats, v.cast, v.election_rule, v.result?.result !== 'no_quorum');
        const { electedIds } = outcome;
        return (
          <div key={v.id} className="rounded-2xl border border-amber-700/70 bg-amber-950/20 p-4 sm:p-5">
            <div className="flex items-center gap-2 text-[12px] font-semibold uppercase tracking-wide text-amber-300">
              <ShieldCheck className="h-4 w-4" /> Do ogłoszenia
            </div>
            <p className="mt-1.5 text-[17px] font-semibold leading-snug text-zinc-100 [overflow-wrap:anywhere]">{strip(v.title)}</p>
            {v.question && <p className="mt-1 text-[14px] text-zinc-400">{v.question}</p>}
            <p className="mt-1 text-[13px] text-zinc-500">Oddano głosów: {v.cast}. Wynik widzi tylko komisja.</p>

            {v.vote_kind === 'election' ? (
              <div className="mt-3 space-y-1 rounded-xl bg-zinc-900/70 p-3 ring-1 ring-zinc-800">
                {(v.candidates ?? []).map((c) => (
                  <div key={c.id} className="flex justify-between gap-3 text-[15px]">
                    <span className={electedIds.has(c.id) ? 'font-semibold text-amber-200' : 'text-zinc-300'}>
                      {c.name}{electedIds.has(c.id) ? ' · wybrany/a' : ''}
                    </span>
                    <span className="tabular-nums text-zinc-300">{c.votes}</span>
                  </div>
                ))}
                {outcome.left > 0 && <p className="pt-1 text-[13px] text-zinc-400">{electionNote(outcome, v.election_rule)}</p>}
              </div>
            ) : v.result?.result ? (
              <div className="mt-3 rounded-xl bg-zinc-900/70 p-3.5 ring-1 ring-zinc-800">
                <div className="grid grid-cols-3 gap-2 text-center">
                  {([['for', v.result.votes_for, 'text-emerald-300'], ['against', v.result.votes_against, 'text-red-300'], ['abstain', v.result.votes_abstain, 'text-zinc-300']] as const).map(([k, n, tone]) => (
                    <div key={k}>
                      <div className={clsx('text-[28px] font-semibold tabular-nums', tone)}>{n}</div>
                      <div className="text-[11px] font-medium text-zinc-500">{labels[k]}</div>
                    </div>
                  ))}
                </div>
                <div className="mt-3 flex items-center justify-between gap-2 border-t border-zinc-800 pt-3 text-[13px]">
                  <span className="text-zinc-500">Uprawnionych obecnych: {v.result.total_eligible}</span>
                  <span className={clsx('rounded-full px-2.5 py-0.5 font-medium', RESULT_TONE[v.result.result])}>
                    {resultLabel({ result: v.result.result, vote_kind: v.vote_kind })}
                  </span>
                </div>
              </div>
            ) : (
              <p className="mt-3 text-[13px] text-zinc-500">Liczenie…</p>
            )}

            <button onClick={() => announce(v)} disabled={busy === v.id}
              className="press mt-4 h-12 w-full rounded-xl bg-amber-600 text-[15px] font-semibold text-white hover:bg-amber-500 disabled:opacity-50">
              {busy === v.id ? 'Ogłaszanie…' : 'Ogłoś wyniki'}
            </button>
          </div>
        );
      })}

      {!open && pending.length === 0 && (
        <div className="rounded-2xl border border-zinc-800 bg-zinc-900/40 px-4 py-6 text-center text-[14px] text-zinc-500">
          Nic do ogłoszenia. Gdy prowadzący zakończy głosowanie, wynik pojawi się tutaj.
        </div>
      )}

      {announced.length > 0 && (
        <div>
          <h2 className="mb-2 text-[13px] font-medium uppercase tracking-wide text-zinc-500">Ogłoszone</h2>
          <div className="overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-900/50">
            {announced.map((v, i) => (
              <div key={v.id} className={clsx('flex items-center justify-between gap-3 px-4 py-3', i > 0 && 'border-t border-zinc-800/80')}>
                <div className="min-w-0 truncate text-[14px] text-zinc-300">{strip(v.title)}</div>
                {v.vote_kind === 'election' ? (
                  <span className="shrink-0 text-[12px] text-zinc-500">wybory · {v.cast} gł.{v.result === 'no_quorum' ? ' · brak kworum' : ''}</span>
                ) : (
                  <div className="flex shrink-0 items-center gap-2">
                    <span className="text-[12px] tabular-nums text-zinc-500">{v.votes_for}-{v.votes_against}-{v.votes_abstain}</span>
                    {v.result && (
                      <span className={clsx('rounded-full px-2 py-0.5 text-[12px] font-medium', RESULT_TONE[v.result])}>
                        {resultLabel({ result: v.result, vote_kind: v.vote_kind })}
                      </span>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </Shell>
  );
}

function Shell({ email, children }: { email: string; children: React.ReactNode }) {
  return (
    <div className="pt-safe pb-safe min-h-dvh bg-zinc-950">
      <div className="mx-auto max-w-xl px-4 pb-10">
        <header className="flex items-center justify-between gap-3 py-3">
          <div className="flex min-w-0 items-center gap-2 text-[14px] font-semibold text-amber-300">
            <ShieldCheck className="h-5 w-5 shrink-0" /> Komisja Skrutacyjna
          </div>
          <div className="flex min-w-0 items-center gap-1">
            <span className="hidden truncate text-[12px] text-zinc-500 sm:inline">{email}</span>
            <SignOutButton />
          </div>
        </header>
        <div className="space-y-5">{children}</div>
      </div>
    </div>
  );
}
