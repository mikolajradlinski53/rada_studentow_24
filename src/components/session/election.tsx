'use client';

import { useEffect, useState } from 'react';
import { clsx } from 'clsx';
import { createClient } from '@/lib/supabase/client';
import { confirmEarlyEnd, failed } from '@/lib/notify';
import { electionNote, electionRuleLabel } from '@/lib/election';
import { fetchElectionResults, outcomeOf } from '@/lib/use-live-session';
import { broadcastPush } from '@/lib/push-client';
import type { AgendaItem, Vote, VoteCandidate, Mandate, ElectionResult, BallotChoice, ElectionRule } from '@/types/database';

const now = () => new Date().toISOString();

/** Chair: open an election on an agenda item (candidates, seats, rule); `again` = another round (or a repeat after no quorum), filled in from the last one. */
export function ElectionOpener({ sessionId, item, onOpened, again }: {
  sessionId: string; item: AgendaItem; onOpened?: () => void;
  again?: { round: number; repeat: boolean; names: string[]; seats: number; rule: ElectionRule };
}) {
  const supabase = createClient();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(again?.names.join('\n') ?? '');
  const [seats, setSeats] = useState(again?.seats ?? 1);
  const [rule, setRule] = useState<ElectionRule>(again?.rule ?? 'plurality');
  const [busy, setBusy] = useState(false);

  const start = async () => {
    const names = text.split('\n').map((s) => s.trim()).filter(Boolean);
    if (names.length < 2) { alert('Podaj co najmniej dwóch kandydatów (po jednym w wierszu).'); return; }
    setBusy(true);
    const { data: vote, error: ve } = await supabase.from('votes').insert({
      session_id: sessionId,
      agenda_item_id: item.id,
      title: `Wybory: ${item.title}${again ? (again.repeat ? ' (powtórzone)' : ` (${again.round}. tura)`) : ''}`,
      vote_type: 'secret',
      vote_kind: 'election',
      seats,
      election_rule: rule,
      status: 'open',
      opened_at: now(),
    }).select('id').single();
    if (failed(ve, ve?.message?.includes('vote_type_mismatch') ? 'Ten punkt ma ustalony inny rodzaj głosowania.' : ve?.message?.includes('votes_one_open') ? 'Trwa już inne głosowanie.' : 'Nie udało się otworzyć wyborów.')) { setBusy(false); return; }

    if (vote) {
      const { error: ce } = await supabase.from('vote_candidates').insert(
        names.map((name, i) => ({ vote_id: vote.id, name, position: i }))
      );
      if (failed(ce, 'Nie udało się zapisać kandydatów. Zamknij to głosowanie i otwórz wybory ponownie.')) { setBusy(false); return; }
      await supabase.rpc('log_audit', { p_action: 'vote.opened', p_target_type: 'vote', p_target_id: vote.id, p_metadata: { kind: 'election' } });
      broadcastPush('vote_opened', vote.id); // after candidates exist, so the tap lands on a full ballot
      onOpened?.(); // the item becomes the current one, so the chair can end it later
    }
    setBusy(false); setOpen(false); setText(again?.names.join('\n') ?? '');
  };

  if (!open) {
    return (
      <button onClick={() => setOpen(true)}
        className="press h-9 rounded-xl px-3 text-[13px] font-medium bg-amber-600 text-white hover:bg-amber-500 transition-colors">
        {again ? (again.repeat ? 'Powtórz wybory' : `${again.round}. tura`) : 'Otwórz wybory'}
      </button>
    );
  }

  return (
    <div className="mt-2 w-full space-y-2 rounded-2xl border border-zinc-700 bg-zinc-900 p-3">
      <textarea value={text} aria-label="Kandydaci" onChange={(e) => setText(e.target.value)} rows={4}
        placeholder={'Kandydaci, jeden w wierszu:\nJan Kowalski\nAnna Nowak'}
        className="w-full rounded-xl border border-zinc-700 bg-zinc-800/80 px-3 py-2.5 text-[15px] leading-relaxed text-zinc-100 placeholder-zinc-600 focus:border-indigo-500 focus:outline-none" />
      <div role="radiogroup" aria-label="Kto wygrywa" className="grid gap-1 rounded-xl bg-zinc-950/60 p-1 ring-1 ring-zinc-800 sm:grid-cols-2">
        {([['plurality', 'Najwięcej głosów'], ['absolute', 'Ponad połowa głosów']] as const).map(([k, name]) => (
          <button key={k} type="button" role="radio" aria-checked={rule === k} onClick={() => setRule(k)}
            className={clsx('h-10 rounded-lg text-[14px] font-medium transition-colors', rule === k ? 'bg-zinc-700/80 text-zinc-50 shadow-sm' : 'text-zinc-400 hover:text-zinc-200')}>
            {name}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={`seats-${item.id}`} className="text-xs text-zinc-400">Miejsca do obsadzenia</label>
        <input id={`seats-${item.id}`} type="number" min={1} max={20} value={seats} onChange={(e) => setSeats(Math.max(1, Number(e.target.value)))}
          className="w-16 h-11 rounded-xl border border-zinc-700 bg-zinc-800/80 px-3 text-[15px] text-zinc-100 focus:border-indigo-500 focus:outline-none" />
        <button onClick={start} disabled={busy}
          className="press h-11 rounded-xl bg-amber-600 px-4 text-[15px] font-semibold text-white hover:bg-amber-500 disabled:opacity-50 transition-colors">
          {busy ? 'Otwieranie…' : 'Otwórz głosowanie'}
        </button>
        <button onClick={() => setOpen(false)} className="press h-9 rounded-xl px-3 text-[13px] text-zinc-400 hover:text-zinc-200">Anuluj</button>
      </div>
    </div>
  );
}

/** Active election card — members pick a candidate; chair closes. Anonymous. */
export function ElectionActive({
  vote, candidates, myMandate, myBallot, isCheckedIn, isChair, presentCount, onVoted, onChanged,
}: {
  vote: Vote;
  candidates: VoteCandidate[];
  myMandate: Mandate | null;
  myBallot: BallotChoice | null;
  isCheckedIn: boolean;
  isChair: boolean;
  presentCount: number;
  /** The server took my ballot. */
  onVoted: () => void;
  onChanged: () => void;
}) {
  const supabase = createClient();
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const multi = vote.seats > 1;

  const toggle = (id: string) => {
    setSelected((cur) => {
      if (cur.includes(id)) return cur.filter((x) => x !== id);
      if (cur.length >= vote.seats) return multi ? cur : [id]; // single-seat: replace
      return [...cur, id];
    });
  };

  const submit = async () => {
    if (busy || !myMandate || myBallot || selected.length < 1) return;
    setBusy(true);
    const { error } = await supabase.rpc('cast_election_ballots', {
      p_vote_id: vote.id, p_mandate_id: myMandate.id, p_candidate_ids: selected,
    });
    setBusy(false);
    if (!error) { navigator.vibrate?.(40); onVoted(); }
    onChanged(); // also after an error: the ballot may have arrived, only the answer got lost
    if (failed(error, error?.message?.includes('vote_not_open') ? 'Wybory zostały już zamknięte.' : error?.message?.includes('mfa_required') ? 'Najpierw potwierdź logowanie kodem z telefonu. Odśwież stronę.' : error?.message?.includes('not_checked_in') ? 'Głosować mogą tylko osoby obecne. Potwierdź obecność albo poproś prowadzącego o wpisanie na listę.' : error?.message?.includes('duplicate') ? 'Twój głos był już oddany.' : 'Nie udało się oddać głosu.')) return;
    supabase.rpc('log_audit', { p_action: 'ballot.cast', p_target_type: 'vote', p_target_id: vote.id, p_metadata: { vote_type: 'secret' } }).then(); // sent only once then() is called
  };

  const close = async () => {
    if (busy || !confirmEarlyEnd(vote, presentCount)) return;
    setBusy(true);
    // Ends the election; with a KR the results wait for its announcement (migration 039).
    const { error } = await supabase.rpc('tally_vote', { p_vote_id: vote.id });
    setBusy(false);
    if (failed(error, 'Nie udało się zakończyć wyborów.')) return;
    onChanged();
    await supabase.rpc('log_audit', { p_action: 'vote.closed', p_target_type: 'vote', p_target_id: vote.id, p_metadata: { kind: 'election' } });
  };

  return (
    <div className="rounded-2xl border-2 border-amber-600 bg-amber-950/20 p-5">
      <div className="mb-3 flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <div className="h-2 w-2 shrink-0 rounded-full bg-amber-400 animate-pulse" />
          <h2 className="truncate text-[13px] font-semibold uppercase tracking-wide text-amber-300">
            Wybory · {vote.seats} {vote.seats === 1 ? 'miejsce' : vote.seats < 5 ? 'miejsca' : 'miejsc'}
          </h2>
        </div>
        <span className="shrink-0 whitespace-nowrap text-[13px] tabular-nums text-zinc-400">{vote.secret_cast_count} / {presentCount} głosów</span>
      </div>
      <p className="text-base font-medium text-zinc-100">{vote.title}</p>
      <p className="mb-4 mt-0.5 text-[13px] text-zinc-400">Zasada: {electionRuleLabel(vote.election_rule)}.</p>

      {isCheckedIn && !myBallot && candidates.length === 0 ? ( // the vote reaches the phone a moment before its candidates
        <p role="status" className="text-center text-sm text-zinc-400">Wczytywanie kandydatów…</p>
      ) : isCheckedIn && !myBallot ? (
        <div className="space-y-3">
          {multi && (
            <p className="text-xs text-amber-300/90">Wybierz do {vote.seats} kandydatów · zaznaczono {selected.length}/{vote.seats}</p>
          )}
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            {candidates.map((c) => {
              const on = selected.includes(c.id);
              return (
                <button key={c.id} onClick={() => toggle(c.id)} aria-pressed={on}
                  className={clsx('rounded-xl py-4 text-sm font-semibold transition-colors active:scale-95',
                    on ? 'bg-amber-600 text-white' : 'bg-zinc-800 text-zinc-100 hover:bg-zinc-700')}>
                  {multi && <span className="mr-1">{on ? '☑' : '☐'}</span>}{c.name}
                </button>
              );
            })}
          </div>
          <button onClick={submit} disabled={busy || selected.length < 1}
            className="w-full rounded-xl bg-amber-600 py-3.5 text-sm font-semibold text-white hover:bg-amber-500 disabled:opacity-40 transition-colors active:scale-95">
            {busy ? 'Wysyłanie…' : 'Oddaj głos'}{multi ? ` (${selected.length}/${vote.seats})` : ''}
          </button>
        </div>
      ) : myBallot ? (
        <div className="text-center text-sm text-amber-300">Głos oddany (tajnie)</div>
      ) : (
        <p className="text-center text-sm text-zinc-500">Potwierdź obecność, aby głosować.</p>
      )}

      {isChair && (
        <button onClick={close} disabled={busy}
          className="disabled:opacity-50 mt-4 w-full rounded-xl border border-amber-600 py-2 text-sm text-amber-300 hover:bg-amber-900/30 transition-colors">
          Zakończ wybory
        </button>
      )}
    </div>
  );
}

/** Closed election — per-candidate results with elected badges. */
export function ElectionResultRow({ vote, runoff }: {
  vote: Vote;
  /** Chair, latest election of the item: offers the next round while seats are free. */
  runoff?: { sessionId: string; item: AgendaItem; round: number };
}) {
  const supabase = createClient();
  const [results, setResults] = useState<ElectionResult[]>([]);
  useEffect(() => {
    fetchElectionResults(supabase, vote).then(setResults);
  }, [vote, supabase]);

  const outcome = results.length ? outcomeOf(vote, results) : null;
  const note = outcome && electionNote(outcome, vote.election_rule);

  return (
    <div className="mt-2 space-y-1 pl-7">
      {results.map((r) => (
        <div key={r.candidate.id} className="flex items-center justify-between text-xs">
          <span className={clsx(r.elected ? 'text-amber-300 font-medium' : 'text-zinc-400')}>
            {r.candidate.name}{r.elected ? ' · wybrany/a' : ''}
          </span>
          <span className="tabular-nums text-zinc-500">{r.count}</span>
        </div>
      ))}
      {note && <p className="pt-1 text-[13px] text-zinc-400">{note}</p>}
      {runoff && outcome && outcome.left > 0 && (
        <div className="pt-1.5">
          <ElectionOpener sessionId={runoff.sessionId} item={runoff.item}
            again={{ round: runoff.round, repeat: !outcome.quorum, names: outcome.next.map((r) => r.name), seats: outcome.left, rule: vote.election_rule ?? 'plurality' }} />
        </div>
      )}
    </div>
  );
}
