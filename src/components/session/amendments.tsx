'use client';

import { useMemo, useState } from 'react';
import { clsx } from 'clsx';
import { ChevronDown, PenLine } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { failed } from '@/lib/notify';
import { Sheet } from '@/components/ui/sheet';
import { amendmentDiff, fits, minimalChange, type DiffPart } from '@/lib/amend';
import type { Amendment } from '@/lib/use-amendments';
import type { AgendaItem, Vote, VoteType } from '@/types/database';

const STATUS: Record<Amendment['status'], { label: string; tone: string }> = {
  proposed: { label: 'Zgłoszona', tone: 'bg-sky-900/40 text-sky-300' },
  accepted: { label: 'Przyjęta', tone: 'bg-emerald-900/50 text-emerald-300' },
  rejected: { label: 'Odrzucona', tone: 'bg-red-900/50 text-red-300' },
  withdrawn: { label: 'Wycofana', tone: 'bg-zinc-800 text-zinc-400' },
  skipped: { label: 'Pominięta', tone: 'bg-zinc-800 text-zinc-400' },
};

const small = 'press h-9 rounded-xl border border-zinc-700 px-3 text-[13px] font-medium text-zinc-200 hover:border-zinc-500 disabled:opacity-50';

function reasonOf(message = '') {
  return message.includes('text_changed') ? 'Tekst projektu zmienił się w tym czasie. Otwórz poprawkę jeszcze raz.'
    : message.includes('too_late') ? 'Na poprawki jest już za późno: ten punkt był głosowany albo się zakończył.'
    : message.includes('too_many') ? 'Masz już 20 zgłoszonych poprawek do tego punktu.'
    : message.includes('wrong_step') ? 'Ta poprawka jest już rozstrzygnięta albo właśnie jest głosowana.'
    : null;
}

export function Diff({ parts }: { parts: DiffPart[] }) {
  return (
    <p className="whitespace-pre-wrap text-[14px] leading-relaxed text-zinc-400 [overflow-wrap:anywhere]">
      {parts.map((p, i) => p.kind === 'same' ? <span key={i}>{p.text}</span>
        : p.kind === 'del' ? <del key={i} className="diff-del text-red-300">{p.text}</del>
        : <ins key={i} className="diff-add rounded-[4px] text-emerald-200 no-underline">{p.text}</ins>)}
    </p>
  );
}

/**
 * Amendments to one draft on the agenda: anyone in the council proposes a change
 * of the text, everyone sees the difference, and the chair opens their votes
 * before the vote on the draft (the database keeps that order).
 */
export function ItemAmendments({ item, text, amendments, votes = [], myMandateId, canManage, open, onOpenVote, onChanged, showText = false }: {
  item: AgendaItem; text: string | null; amendments: Amendment[]; votes?: Vote[]; myMandateId?: string; canManage: boolean;
  /** Before or during the sitting. */
  open: boolean;
  /** The chair of a sitting under way, when no other vote is open. */
  onOpenVote?: (a: Amendment, type: VoteType) => void;
  onChanged: () => void;
  /** Where the draft isn't printed next to the item already. */
  showText?: boolean;
}) {
  const [writing, setWriting] = useState(false);
  const [busy, setBusy] = useState(false);
  const mine = amendments.filter((a) => a.agenda_item_id === item.id);
  const voted = votes.some((v) => v.agenda_item_id === item.id && !v.amendment_id && !v.floor_request_id);
  const draft = (item.item_type === 'resolution' || item.item_type === 'opinion') && !!text?.trim();
  const canPropose = open && draft && !voted && !!myMandateId && item.status !== 'completed' && (item.approval_status ?? 'approved') === 'approved';
  if (!mine.length && !canPropose && !(showText && draft)) return null;

  const drop = async (a: Amendment, own: boolean) => {
    if (!confirm(own ? 'Wycofać poprawkę?' : `Pominąć poprawkę ${a.no}? Rada nie będzie nad nią głosować.`)) return;
    setBusy(true);
    const { error } = await createClient().rpc('drop_amendment', { p_id: a.id });
    setBusy(false);
    failed(error, reasonOf(error?.message) ?? 'Nie udało się zapisać.');
    onChanged();
  };

  return (
    <div className="mt-2 space-y-2">
      {showText && draft && (
        <details className="group">
          <summary className="press inline-flex h-8 cursor-pointer list-none items-center gap-1 text-[13px] font-medium text-indigo-300 [&::-webkit-details-marker]:hidden">
            Treść projektu <ChevronDown className="h-3.5 w-3.5 transition-transform duration-200 group-open:rotate-180" />
          </summary>
          <p className="mt-1 whitespace-pre-wrap rounded-xl bg-zinc-950/40 p-3 text-[14px] leading-relaxed text-zinc-300 ring-1 ring-zinc-800 [overflow-wrap:anywhere]">{text}</p>
        </details>
      )}
      {mine.map((a) => {
        const waiting = a.status === 'proposed';
        const itsVotes = votes.filter((v) => v.amendment_id === a.id && v.result !== 'no_quorum');
        const stale = waiting && !fits(text, a.old_text);
        const own = a.mandate_id === myMandateId;
        return (
          <article key={a.id} aria-label={`Poprawka ${a.no}`} className="rise rounded-xl bg-zinc-950/30 p-3 ring-1 ring-zinc-800">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="text-[13px] font-medium text-zinc-200">Poprawka {a.no}</span>
              <span className="min-w-0 truncate text-[13px] text-zinc-500">{a.mandate?.profile?.full_name}</span>
              <span key={a.status} className={clsx('rounded-full px-2 py-0.5 text-[11px] font-medium', a.status !== 'proposed' && 'pop', STATUS[a.status].tone)}>
                {waiting && itsVotes.length ? 'W głosowaniu' : STATUS[a.status].label}
              </span>
            </div>
            <div className="mt-1.5"><Diff parts={amendmentDiff(waiting || a.applied ? text ?? '' : '', a.old_text, a.new_text, a.applied ? a.new_text : a.old_text)} /></div>
            {a.reason && <p className="mt-1.5 text-[13px] text-zinc-500 [overflow-wrap:anywhere]">{a.reason}</p>}
            {stale && <p className="mt-1.5 text-[13px] text-amber-300">Ten fragment projektu już się zmienił, więc nad poprawką nie da się głosować. Można ją zgłosić od nowa.</p>}
            {a.status === 'accepted' && a.applied === false && <p className="mt-1.5 text-[13px] text-amber-300">Rada przyjęła poprawkę, ale tekst zmienił się w tym czasie. Prowadzący musi go poprawić ręcznie.</p>}
            {waiting && !itsVotes.length && open && (
              <div className="mt-2.5 flex flex-wrap gap-2 empty:hidden">
                {onOpenVote && !stale && (['open', 'secret'] as const).filter((t) => (item.vote_type ?? t) === t).map((t) => (
                  <button key={t} disabled={busy} onClick={() => onOpenVote(a, t)}
                    className="press h-9 rounded-xl bg-indigo-600 px-3 text-[13px] font-semibold text-white hover:bg-indigo-500 disabled:opacity-50">
                    Głosuj poprawkę {t === 'open' ? 'jawnie' : 'tajnie'}
                  </button>
                ))}
                {own ? <button className={small} disabled={busy} onClick={() => drop(a, true)}>Wycofaj</button>
                  : canManage && <button className={small} disabled={busy} onClick={() => drop(a, false)}>Pomiń</button>}
              </div>
            )}
          </article>
        );
      })}
      {canPropose && (
        <button onClick={() => setWriting(true)} className="press inline-flex h-9 items-center gap-1.5 rounded-xl text-[13px] font-medium text-indigo-300 hover:text-indigo-200">
          <PenLine className="h-3.5 w-3.5" /> Zaproponuj poprawkę
        </button>
      )}
      {writing && text && <AmendmentForm itemId={item.id} text={text} onClose={() => setWriting(false)} onSent={() => { setWriting(false); onChanged(); }} />}
    </div>
  );
}

function AmendmentForm({ itemId, text, onClose, onSent }: { itemId: string; text: string; onClose: () => void; onSent: () => void }) {
  // The text as it was when writing began: a change under the author's hands must not become part of the amendment.
  const [base] = useState(text);
  const [edited, setEdited] = useState(text);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const change = useMemo(() => minimalChange(base, edited), [base, edited]);
  const field = 'w-full rounded-xl border border-zinc-700 bg-zinc-800/80 px-3 py-2.5 text-[16px] leading-relaxed text-zinc-100 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/30';

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!change || busy) return;
    setBusy(true);
    setError(null);
    const { error: err } = await createClient().rpc('propose_amendment', { p_item_id: itemId, p_old: change.oldText, p_new: change.newText, p_reason: reason });
    setBusy(false);
    if (err) { setError(reasonOf(err.message) ?? 'Nie udało się wysłać poprawki. Spróbuj ponownie.'); return; }
    onSent();
  };

  return (
    <Sheet open onClose={onClose} title="Poprawka" description="Popraw tekst. Rada zobaczy tylko to, co zmieniasz." className="sm:max-w-xl">
      <form onSubmit={send} className="space-y-4">
        <div>
          <label htmlFor="am-text" className="mb-1.5 block px-1 text-[13px] font-medium text-zinc-400">Treść projektu</label>
          <textarea id="am-text" rows={8} maxLength={20000} value={edited} onChange={(e) => setEdited(e.target.value)} className={field} />
        </div>
        {change && (
          <div className="rise rounded-xl bg-zinc-950/40 p-3 ring-1 ring-zinc-800" aria-label="Podgląd zmiany">
            <Diff parts={amendmentDiff(base, change.oldText, change.newText)} />
          </div>
        )}
        <div>
          <label htmlFor="am-reason" className="mb-1.5 block px-1 text-[13px] font-medium text-zinc-400">Uzasadnienie (opcjonalnie)</label>
          <textarea id="am-reason" rows={2} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} className={field} />
        </div>
        {error && <p role="alert" className="px-1 text-sm text-red-400">{error}</p>}
        <button type="submit" disabled={!change || busy}
          className="press h-12 w-full rounded-xl bg-indigo-600 text-[15px] font-semibold text-white hover:bg-indigo-500 disabled:opacity-40">
          {busy ? 'Wysyłanie…' : 'Zgłoś poprawkę'}
        </button>
      </form>
    </Sheet>
  );
}
