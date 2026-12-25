'use client';

import { useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { clsx } from 'clsx';
import { Plus, ThumbsUp } from 'lucide-react';
import { Sheet } from '@/components/ui/sheet';
import { SimilarResolutions } from '@/components/session/similar-resolutions';
import { broadcastPush } from '@/lib/push-client';
import { plural } from '@/lib/plural';
import { moveProposal, proposalToAgenda, saveProposal, supportProposal } from './actions';

type Named = { profile: { full_name: string | null } | null } | null;
export type Proposal = {
  id: string; mandate_id: string; title: string; body: string; reason: string | null; answer: string | null; created_at: string;
  status: 'draft' | 'open' | 'submitted' | 'on_agenda' | 'declined' | 'withdrawn';
  author: Named; supports: { mandate_id: string; mandate: Named }[];
  /** Hidden from councillors until the KR approves the item. */
  item: { session: { id: string; title: string; status: string } | null } | null;
};
export type Upcoming = { id: string; title: string };

const secondary = 'press h-10 rounded-xl border border-zinc-700 px-3.5 text-[14px] font-medium text-zinc-200 hover:border-zinc-500 disabled:opacity-50';
const primary = 'press h-10 rounded-xl bg-indigo-600 px-4 text-[14px] font-semibold text-white hover:bg-indigo-500 disabled:opacity-50';
const field = 'w-full rounded-xl border border-zinc-700 bg-zinc-800/80 px-3 text-[16px] text-zinc-100 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/30';
const label = 'mb-1.5 block px-1 text-[13px] font-medium text-zinc-400';

export function NewProposal({ org }: { org: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button onClick={() => setOpen(true)} className="press flex h-10 shrink-0 items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 text-sm font-semibold text-white hover:bg-indigo-500">
        <Plus className="h-4 w-4" /> Nowy projekt
      </button>
      {open && <ProposalForm org={org} onClose={() => setOpen(false)} />}
    </>
  );
}

function ProposalForm({ org, proposal, onClose }: { org: string; proposal?: Proposal; onClose: () => void }) {
  const router = useRouter();
  const [title, setTitle] = useState(proposal?.title ?? '');
  const [body, setBody] = useState(proposal?.body ?? '');
  const [reason, setReason] = useState(proposal?.reason ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, startTransition] = useTransition();
  const resets = !!proposal?.supports.length && (title.trim() !== proposal.title || body.trim() !== proposal.body);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setError(null);
    startTransition(async () => {
      const res = await saveProposal(org, proposal?.id ?? null, title, body, reason);
      if (res.error) { setError(res.error); return; }
      onClose();
      router.refresh();
    });
  };

  return (
    <Sheet open onClose={onClose} title={proposal ? 'Popraw projekt' : 'Nowy projekt uchwały'} className="sm:max-w-xl"
      description={proposal ? undefined : 'Zapisze się jako szkic, który widzisz tylko Ty.'}>
      <form onSubmit={submit} className="space-y-4">
        <div>
          <label htmlFor="p-title" className={label}>Tytuł</label>
          <input id="p-title" required maxLength={300} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="np. Dofinansowanie balu" className={`${field} h-12`} />
        </div>
        {!proposal && <SimilarResolutions title={title} />}
        <div>
          <label htmlFor="p-body" className={label}>Treść uchwały</label>
          <textarea id="p-body" required rows={7} maxLength={20000} value={body} onChange={(e) => setBody(e.target.value)}
            placeholder="Rada przeznacza 2000 zł na…" className={`${field} py-2.5 leading-relaxed`} />
          <p className="mt-1.5 px-1 text-[13px] text-zinc-500">Będzie paragrafem 1. Wejście w życie dopisze się samo.</p>
        </div>
        <div>
          <label htmlFor="p-reason" className={label}>Uzasadnienie (opcjonalnie)</label>
          <textarea id="p-reason" rows={3} maxLength={5000} value={reason} onChange={(e) => setReason(e.target.value)} className={`${field} py-2.5 leading-relaxed`} />
        </div>
        {resets && <p className="rise px-1 text-[13px] text-amber-300">Zmieniasz tekst, więc poparcie zacznie się od zera.</p>}
        {error && <p role="alert" className="px-1 text-sm text-red-400">{error}</p>}
        <button type="submit" disabled={busy || !title.trim() || !body.trim()}
          className="press h-12 w-full rounded-xl bg-indigo-600 text-[15px] font-semibold text-white hover:bg-indigo-500 disabled:opacity-40">
          {busy ? 'Zapisywanie…' : proposal ? 'Zapisz' : 'Zapisz szkic'}
        </button>
      </form>
    </Sheet>
  );
}

export function ProposalCard({ org, proposal: p, myMandateId, canManage, canSupport, sittings }: {
  org: string; proposal: Proposal; myMandateId: string; canManage: boolean; canSupport: boolean; sittings: Upcoming[];
}) {
  const router = useRouter();
  const [busy, startTransition] = useTransition();
  const [open, setOpen] = useState<'edit' | 'agenda' | 'decline' | null>(null);
  const [sitting, setSitting] = useState(sittings[0]?.id ?? '');
  const [answer, setAnswer] = useState('');
  const [error, setError] = useState<string | null>(null);
  const mine = !!myMandateId && p.mandate_id === myMandateId;
  const supported = p.supports.some((s) => s.mandate_id === myMandateId);
  const names = p.supports.map((s) => s.mandate?.profile?.full_name ?? '-').sort((a, b) => a.localeCompare(b, 'pl'));
  const session = p.item?.session ?? null;
  // The chair sees every item, so a missing one was deleted.
  const again = p.status === 'on_agenda' && canManage && (!session || session.status === 'cancelled');

  const run = (action: () => Promise<{ error?: string; id?: string }>, then?: (id?: string) => void) => {
    setError(null);
    startTransition(async () => {
      const res = await action();
      if (res.error) setError(res.error); else { setOpen(null); then?.(res.id); }
      router.refresh();
    });
  };

  return (
    <article aria-label={p.title} className="rounded-2xl border border-zinc-800 bg-zinc-900/50 p-4 sm:p-5">
      <h3 className="text-[16px] font-semibold text-zinc-100 [overflow-wrap:anywhere]">{p.title}</h3>
      <p className="mt-0.5 text-[13px] text-zinc-500">{p.author?.profile?.full_name ?? '-'}</p>
      <p className="mt-2 whitespace-pre-wrap text-[15px] leading-relaxed text-zinc-300 [overflow-wrap:anywhere]">{p.body}</p>
      {p.reason && (
        <details className="mt-2">
          <summary className="cursor-pointer text-[13px] font-medium text-indigo-300">Uzasadnienie</summary>
          <p className="mt-1.5 whitespace-pre-wrap text-[14px] leading-relaxed text-zinc-400 [overflow-wrap:anywhere]">{p.reason}</p>
        </details>
      )}

      {names.length > 0 && (
        <details className="mt-3">
          <summary className="cursor-pointer text-[13px] text-zinc-400">
            <span key={names.length} className="pop inline-block font-semibold tabular-nums text-zinc-100">{names.length}</span> {plural(names.length, 'osoba popiera', 'osoby popierają', 'osób popiera')}
          </summary>
          <p className="mt-1 text-[13px] leading-relaxed text-zinc-500">{names.join(', ')}</p>
        </details>
      )}
      {p.status === 'on_agenda' && (session ? (
        <Link href={`/${org}/sessions/${session.id}`} className="press mt-3 inline-block text-[14px] text-indigo-300">
          {session.status === 'cancelled' ? 'Odwołane posiedzenie' : 'W porządku obrad'}: {session.title}
        </Link>
      ) : <p className="mt-3 text-[13px] text-zinc-500">{canManage ? 'Punkt usunięto z porządku obrad.' : 'Radni zobaczą punkt po akceptacji Komisji Rewizyjnej.'}</p>)}
      {p.status === 'withdrawn' && <p className="mt-3 text-[13px] text-zinc-500">Wycofany przez autora.</p>}
      {p.answer && (
        <p className="mt-3 whitespace-pre-wrap rounded-xl bg-amber-950/20 p-3 text-[14px] leading-relaxed text-zinc-200 ring-1 ring-amber-800/50 [overflow-wrap:anywhere]">
          <span className="font-medium text-amber-300">Odmowa prezydium: </span>{p.answer}
        </p>
      )}

      {open === 'agenda' && (
        <div className="rise mt-4 space-y-2.5">
          <label htmlFor={`s-${p.id}`} className={label}>Posiedzenie</label>
          {sittings.length ? (
            <>
              <select id={`s-${p.id}`} value={sitting} onChange={(e) => setSitting(e.target.value)} className={`${field} h-11`}>
                {sittings.map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}
              </select>
              <button className={primary} disabled={busy} onClick={() => run(() => proposalToAgenda(org, p.id, sitting), (id) => { if (id) broadcastPush('agenda_review', id); })}>Dodaj punkt</button>
            </>
          ) : <p className="px-1 text-[14px] text-zinc-400">Nie ma zaplanowanego posiedzenia.</p>}
        </div>
      )}
      {open === 'decline' && (
        <div className="rise mt-4 space-y-2.5">
          <label htmlFor={`d-${p.id}`} className={label}>Dlaczego nie (zobaczy to cała rada)</label>
          <textarea id={`d-${p.id}`} rows={3} maxLength={2000} value={answer} onChange={(e) => setAnswer(e.target.value)} className={`${field} py-2.5`} />
          <button className={primary} disabled={busy || !answer.trim()} onClick={() => run(() => moveProposal(org, p.id, 'declined', answer))}>Zapisz odmowę</button>
        </div>
      )}
      {open === 'edit' && <ProposalForm org={org} proposal={p} onClose={() => setOpen(null)} />}
      {error && <p role="alert" className="mt-3 text-sm text-red-400">{error}</p>}

      <div className="mt-4 flex flex-wrap gap-2 empty:hidden">
        {!mine && canSupport && (p.status === 'open' || p.status === 'submitted') && (
          <button aria-pressed={supported} disabled={busy} onClick={() => run(() => supportProposal(org, p.id, !supported))}
            className={clsx('press inline-flex h-10 items-center gap-1.5 rounded-xl px-3.5 text-[14px] font-medium disabled:opacity-50',
              supported ? 'bg-emerald-900/50 text-emerald-300' : 'border border-zinc-700 text-zinc-200 hover:border-zinc-500')}>
            <ThumbsUp key={String(supported)} className={clsx('h-4 w-4', supported && 'pop')} /> {supported ? 'Popierasz' : 'Popieram'}
          </button>
        )}
        {mine && p.status === 'draft' && <button className={primary} disabled={busy} onClick={() => run(() => moveProposal(org, p.id, 'open'))}>Pokaż radzie</button>}
        {mine && (p.status === 'draft' || p.status === 'open') && (
          <>
            <button className={p.status === 'open' ? primary : secondary} disabled={busy}
              onClick={() => { if (confirm('Wysłać do prezydium? Potem tekstu nie można już zmienić.')) run(() => moveProposal(org, p.id, 'submitted')); }}>Wyślij do prezydium</button>
            <button className={secondary} disabled={busy} onClick={() => setOpen('edit')}>Popraw</button>
          </>
        )}
        {mine && ['draft', 'open', 'submitted'].includes(p.status) && (
          <button className={secondary} disabled={busy} onClick={() => { if (confirm('Wycofać projekt? Tej decyzji nie można cofnąć.')) run(() => moveProposal(org, p.id, 'withdrawn')); }}>Wycofaj</button>
        )}
        {canManage && (p.status === 'submitted' || again) && <button className={primary} disabled={busy} onClick={() => setOpen(open === 'agenda' ? null : 'agenda')}>Do porządku obrad</button>}
        {canManage && p.status === 'submitted' && <button className={secondary} disabled={busy} onClick={() => setOpen(open === 'decline' ? null : 'decline')}>Odmów</button>}
      </div>
    </article>
  );
}
