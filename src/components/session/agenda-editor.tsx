'use client';

import { EmptyIcon } from '@/components/ui/empty-icon';
import { useState } from 'react';
import { clsx } from 'clsx';
import { ArrowDown, ArrowUp, Check, Clock, ListPlus, Pencil, Plus, Trash2, X } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { failed } from '@/lib/notify';
import { broadcastPush } from '@/lib/push-client';
import type { AgendaItem, AgendaItemType, VoteType } from '@/types/database';
import { AgendaMaterials } from './agenda-materials';
import { AgendaComments } from './agenda-comments';
import { SimilarResolutions } from './similar-resolutions';
import { ItemAmendments } from './amendments';
import { useAmendments } from '@/lib/use-amendments';
import { useNews } from '@/lib/use-news';
import { plural } from '@/lib/plural';

const ITEM_TYPE_LABELS: Record<AgendaItemType, string> = {
  procedural: 'Proceduralne',
  discussion: 'Dyskusja',
  resolution: 'Uchwała',
  election: 'Wybory',
  opinion: 'Opinia',
  information: 'Informacja',
};

const ITEM_TYPE_TONE: Record<AgendaItemType, string> = {
  procedural: 'bg-zinc-800 text-zinc-400',
  discussion: 'bg-sky-900/40 text-sky-300',
  resolution: 'bg-indigo-900/40 text-indigo-300',
  election: 'bg-amber-900/40 text-amber-300',
  opinion: 'bg-emerald-900/40 text-emerald-300',
  information: 'bg-zinc-800 text-zinc-400',
};

// Items voted on: open/secret is announced with the agenda (migration 037).
const VOTED: AgendaItemType[] = ['resolution', 'opinion'];

interface AgendaEditorProps {
  sessionId: string;
  initialItems: AgendaItem[];
  canEdit: boolean;
  /** Materials can be managed even during a live sitting (agenda itself is frozen). */
  canManageMaterials?: boolean;
  /** Open/secret and the question can still be set until the sitting ends (not after). */
  canEditVoting?: boolean;
  orgId?: string;
  /** Caller's mandate (to post questions); empty for a superadmin without a seat. */
  myMandateId?: string;
  /** Komisja Rewizyjna member: approves / rejects pending items (migration 048). */
  canReview?: boolean;
  /** Before or during the sitting: drafts can be amended (migration 066). */
  canAmend?: boolean;
  /** A subset of the agenda (KR review list): number items by their real position. */
  numberFromPosition?: boolean;
}

export function AgendaEditor({ sessionId, initialItems, canEdit, canManageMaterials = canEdit, canEditVoting = canEdit, orgId, myMandateId, canReview = false, canAmend = false, numberFromPosition = false }: AgendaEditorProps) {
  const [items, setItems] = useState<AgendaItem[]>(initialItems);
  // For those who read the agenda, not for the one who writes it; before and during the sitting.
  const news = useNews(sessionId, initialItems, canAmend && !canManageMaterials && !numberFromPosition);
  const marks = Object.values(news.items);
  const count = (n: number, one: string, few: string, many: string) => (n ? [`${n} ${plural(n, one, few, many)}`] : []);
  const summary = [
    ...count(marks.filter((m) => m === 'new').length, 'nowy punkt', 'nowe punkty', 'nowych punktów'),
    ...count(marks.filter((m) => m === 'changed').length, 'zmieniony punkt', 'zmienione punkty', 'zmienionych punktów'),
    ...count(news.files.size, 'nowy plik', 'nowe pliki', 'nowych plików'),
  ].join(', ');
  const [reviewing, setReviewing] = useState<string | null>(null);

  // An adopted amendment changes the draft: take the new text over.
  const loadTexts = async () => {
    const { data } = await createClient().from('agenda_items').select('id, description').eq('session_id', sessionId);
    if (data) setItems((cur) => cur.map((i) => ({ ...i, description: data.find((d) => d.id === i.id)?.description ?? null })));
  };
  const { amendments, reload } = useAmendments(sessionId, () => { void loadTexts(); });

  // The DB decides the approval state (a new or changed item waits for the KR);
  // take the saved row back and tell the KR when it needs their review.
  const applyRow = (row: AgendaItem) => {
    setItems((cur) => cur.map((i) => (i.id === row.id ? { ...i, ...row, attachments: i.attachments } : i)));
    if (row.approval_status === 'pending') broadcastPush('agenda_review', row.id);
  };

  const review = async (item: AgendaItem, approve: boolean) => {
    let note: string | null = null;
    if (!approve) {
      note = prompt(`Dlaczego odrzucasz „${item.title}”? Prowadzący zobaczy tę uwagę.`)?.trim() ?? null;
      if (!note) return;
    }
    setReviewing(item.id);
    const supabase = createClient();
    const { error } = await supabase.rpc('review_agenda_item', { p_item_id: item.id, p_approve: approve, p_note: note });
    setReviewing(null);
    if (failed(error, 'Nie udało się zapisać decyzji.')) return;
    setItems((cur) => cur.map((i) => (i.id === item.id
      ? { ...i, approval_status: approve ? 'approved' : 'rejected', approval_note: note } : i)));
    broadcastPush('agenda_reviewed', item.id);
  };
  const [editing, setEditing] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newType, setNewType] = useState<AgendaItemType>('discussion');
  const [newVoteType, setNewVoteType] = useState<VoteType>('open');
  const [newQuestion, setNewQuestion] = useState('');
  const [newDraft, setNewDraft] = useState('');
  const [saving, setSaving] = useState(false);

  const handleAdd = async () => {
    if (!newTitle.trim() || saving) return;
    setSaving(true);
    const { data, error } = await createClient()
      .from('agenda_items')
      .insert({
        session_id: sessionId, position: Math.max(0, ...items.map((i) => i.position)) + 1, title: newTitle.trim(), item_type: newType,
        vote_type: VOTED.includes(newType) ? newVoteType : null,
        vote_question: VOTED.includes(newType) ? newQuestion.trim() || null : null,
        // The draft members vote on; it becomes § 1 of the resolution (migration 045).
        description: VOTED.includes(newType) ? newDraft.trim() || null : null,
      })
      .select()
      .single();
    if (failed(error, 'Nie udało się dodać punktu.')) { setSaving(false); return; }
    if (data) {
      setItems([...items, data]);
      if (data.approval_status === 'pending') broadcastPush('agenda_review', data.id);
      setNewTitle('');
      setNewType('discussion');
      setNewVoteType('open');
      setNewQuestion('');
      setNewDraft('');
      setShowForm(false);
    }
    setSaving(false);
  };

  const setVoteType = async (item: AgendaItem, voteType: VoteType) => {
    const { data, error } = await createClient().from('agenda_items').update({ vote_type: voteType }).eq('id', item.id).select().single();
    if (failed(error, 'Nie udało się zmienić rodzaju głosowania.')) return;
    if (data) applyRow(data);
  };

  const setQuestion = async (item: AgendaItem, q: string) => {
    const vote_question = q.trim() || null;
    if (vote_question === (item.vote_question ?? null)) return;
    const { data, error } = await createClient().from('agenda_items').update({ vote_question }).eq('id', item.id).select().single();
    if (failed(error, 'Nie udało się zapisać pytania.')) return;
    if (data) applyRow(data);
  };

  const setDraft = async (item: AgendaItem, text: string) => {
    const description = text.trim() || null;
    if (description === (item.description ?? null)) return;
    const { data, error } = await createClient().from('agenda_items').update({ description }).eq('id', item.id)
      .filter('description', item.description === null ? 'is' : 'eq', item.description).select().maybeSingle();
    if (failed(error, 'Nie udało się zapisać projektu.')) return;
    if (data) { applyRow(data); return; }
    // Somebody else, or an adopted amendment, was first: never write over that.
    alert('Tekst projektu zmienił się w tym czasie. Pokazujemy aktualny, wprowadź swoją zmianę jeszcze raz.');
    await loadTexts();
  };

  const handleRemove = async (item: AgendaItem) => {
    if (!confirm(`Usunąć punkt „${item.title}” z porządku obrad?`)) return;
    const { error } = await createClient().from('agenda_items').delete().eq('id', item.id);
    if (failed(error, 'Nie udało się usunąć punktu.')) return;
    const rest = items.filter((i) => i.id !== item.id);
    setItems(rest);
    if (rest.length) await saveOrder(rest); // the numbers close up, also in the protocol
  };

  const saveOrder = async (next: AgendaItem[]) => {
    const { error } = await createClient().rpc('order_agenda', { p_session_id: sessionId, p_item_ids: next.map((i) => i.id) });
    if (failed(error, error?.message?.includes('agenda_changed_meanwhile')
      ? 'Ktoś w tym czasie zmienił porządek obrad. Odśwież stronę.' : 'Nie udało się zapisać kolejności.')) return;
    setItems(next.map((i, n) => ({ ...i, position: n + 1 })));
  };

  const move = async (idx: number, by: 1 | -1) => {
    const next = [...items];
    [next[idx], next[idx + by]] = [next[idx + by], next[idx]];
    setSaving(true);
    await saveOrder(next);
    setSaving(false);
  };

  const saveItem = async (item: AgendaItem, title: string, type: AgendaItemType) => {
    if (title === item.title && type === item.item_type) { setEditing(null); return; }
    setSaving(true);
    const { data, error } = await createClient().from('agenda_items')
      .update({ title, item_type: type, vote_type: VOTED.includes(type) ? item.vote_type ?? 'open' : null })
      .eq('id', item.id).select().single();
    setSaving(false);
    if (failed(error, 'Nie udało się zapisać punktu.')) return;
    if (data) applyRow(data);
    setEditing((cur) => (cur === item.id ? null : cur)); // another item may have been opened meanwhile
  };

  if (!items.length && !canEdit) {
    return (
      <div className="rounded-2xl border border-dashed border-zinc-800 px-6 py-10 text-center">
        <EmptyIcon icon={ListPlus} />
        <p className="mt-3 text-[15px] text-zinc-300">Porządek obrad nie jest jeszcze ustalony</p>
        <p className="mt-1 text-[13px] text-zinc-500">Pojawi się tutaj, gdy prowadzący go przygotuje.</p>
      </div>
    );
  }

  return (
    <div className="overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-900/50">
      {summary && (
        <p className="rise border-b border-zinc-800/80 bg-sky-950/20 px-4 py-2.5 text-[14px] text-sky-200">Od Twojej ostatniej wizyty: {summary}.</p>
      )}
      {items.map((item, idx) => (
        <div key={item.id} className={clsx('flex items-start gap-3 px-4 py-3.5', idx > 0 && 'border-t border-zinc-800/80')}>
          <span className="mt-px flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-zinc-800 text-[12px] font-semibold tabular-nums text-zinc-300">
            {numberFromPosition ? item.position : idx + 1}
          </span>
          <div className="min-w-0 flex-1">
            {editing === item.id ? (
              <ItemEditor item={item} first={idx === 0} last={idx === items.length - 1} busy={saving}
                onMove={(by) => move(idx, by)} onSave={(title, type) => saveItem(item, title, type)} onCancel={() => setEditing(null)} />
            ) : <div className="text-[15px] leading-snug text-zinc-100 [overflow-wrap:anywhere]">{item.title}</div>}
            {news.items[item.id] && (
              <span className="mr-1.5 mt-1.5 inline-block rounded-full bg-sky-900/50 px-2 py-0.5 text-[11px] font-medium text-sky-300">
                {news.items[item.id] === 'new' ? 'Nowy punkt' : 'Zmieniony'}
              </span>
            )}
            <Approval item={item} canReview={canReview} busy={reviewing === item.id} onReview={(ok) => review(item, ok)} />
            {item.description && !(canEditVoting && VOTED.includes(item.item_type)) && (
              <p className="mt-1 whitespace-pre-line text-[13px] leading-relaxed text-zinc-500">{item.description}</p>
            )}
            {item.vote_question && !canEditVoting && <p className="mt-1 text-[14px] font-medium leading-snug text-zinc-200">{item.vote_question}</p>}
            <span className={clsx('mt-1.5 inline-block rounded-full px-2 py-0.5 text-[11px] font-medium', ITEM_TYPE_TONE[item.item_type])}>
              {ITEM_TYPE_LABELS[item.item_type]}
            </span>
            {VOTED.includes(item.item_type) && (canEditVoting ? (
              <>
                <VoteTypePicker value={item.vote_type ?? null} onChange={(v) => setVoteType(item, v)} />
                <QuestionEditor value={item.vote_question ?? ''} onSave={(q) => setQuestion(item, q)} />
                <DraftEditor key={item.description ?? ''} value={item.description ?? ''} opinion={item.item_type === 'opinion'} onSave={(t) => setDraft(item, t)} />
              </>
            ) : item.vote_type ? (
              <span className="ml-1.5 mt-1.5 inline-block rounded-full bg-zinc-800 px-2 py-0.5 text-[11px] font-medium text-zinc-300">
                {item.vote_type === 'secret' ? 'Głosowanie tajne' : 'Głosowanie jawne'}
              </span>
            ) : null)}
            <ItemAmendments item={item} text={item.description} amendments={amendments} myMandateId={myMandateId}
              canManage={canManageMaterials} open={canAmend} onChanged={() => void reload()} />
            <AgendaMaterials itemId={item.id} sessionId={sessionId} orgId={orgId}
              canEdit={canManageMaterials} initial={item.attachments ?? []} fresh={news.files} />
            <AgendaComments itemId={item.id} myMandateId={myMandateId} canModerate={canManageMaterials} />
          </div>
          {canEdit && (
            <div className="-mr-2 -mt-1 flex shrink-0 flex-col">
              <button onClick={() => setEditing(editing === item.id ? null : item.id)} aria-expanded={editing === item.id}
                aria-label={`Popraw lub przesuń punkt ${idx + 1}`}
                className="press flex h-10 w-10 items-center justify-center rounded-xl text-zinc-500 hover:bg-zinc-800/60 hover:text-zinc-200">
                <Pencil className="h-4 w-4" />
              </button>
              <button
                onClick={() => handleRemove(item)}
                aria-label={`Usuń punkt ${idx + 1}`}
                className="press flex h-10 w-10 items-center justify-center rounded-xl text-zinc-500 hover:bg-red-950/30 hover:text-red-400"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
          )}
        </div>
      ))}

      {canEdit && (
        showForm ? (
          <div className={clsx('space-y-3 p-4', items.length > 0 && 'border-t border-zinc-800/80')}>
            <label htmlFor="agenda-title" className="sr-only">Tytuł punktu</label>
            <input
              id="agenda-title"
              type="text"
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              placeholder="Tytuł punktu porządku obrad"
              autoFocus
              onKeyDown={(e) => e.key === 'Enter' && handleAdd()}
              className="h-12 w-full rounded-xl border border-zinc-700 bg-zinc-800/80 px-4 text-[16px] text-zinc-100 placeholder-zinc-600 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/30"
            />
            <TypePicker value={newType} onChange={setNewType} />
            {newType === 'resolution' && <SimilarResolutions title={newTitle} />}
            {VOTED.includes(newType) && <VoteTypePicker value={newVoteType} onChange={setNewVoteType} />}
            {VOTED.includes(newType) && (
              <textarea value={newQuestion} onChange={(e) => setNewQuestion(e.target.value)} rows={2} maxLength={500}
                placeholder="Pytanie do głosowania (opcjonalnie), np. Czy jesteś za zaakceptowaniem…?"
                className="w-full rounded-xl border border-zinc-700 bg-zinc-800/80 px-4 py-3 text-[16px] text-zinc-100 placeholder-zinc-600 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/30" />
            )}
            {VOTED.includes(newType) && (
              <textarea value={newDraft} onChange={(e) => setNewDraft(e.target.value)} rows={4} maxLength={20000}
                aria-label="Projekt uchwały"
                placeholder={newType === 'opinion' ? 'Treść opinii (opcjonalnie), trafi do uchwały po przyjęciu' : 'Projekt uchwały (opcjonalnie): treść § 1, np. Rada przyjmuje budżet…'}
                className="w-full rounded-xl border border-zinc-700 bg-zinc-800/80 px-4 py-3 text-[16px] text-zinc-100 placeholder-zinc-600 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/30" />
            )}
            <div className="grid grid-cols-[1fr_2fr] gap-2.5">
              <button
                onClick={() => { setShowForm(false); setNewTitle(''); }}
                className="press h-11 rounded-xl border border-zinc-700 text-[15px] text-zinc-300"
              >
                Anuluj
              </button>
              <button
                onClick={handleAdd}
                disabled={saving || !newTitle.trim()}
                className="press h-11 rounded-xl bg-indigo-600 text-[15px] font-semibold text-white hover:bg-indigo-500 disabled:opacity-40"
              >
                {saving ? 'Dodawanie…' : 'Dodaj punkt'}
              </button>
            </div>
          </div>
        ) : (
          <button
            onClick={() => setShowForm(true)}
            className={clsx('press flex h-12 w-full items-center gap-3 px-4 text-[15px] font-medium text-indigo-300 hover:bg-zinc-800/40',
              items.length > 0 && 'border-t border-zinc-800/80')}
          >
            <span className="flex h-6 w-6 items-center justify-center rounded-full bg-indigo-600 text-white">
              <Plus className="h-3.5 w-3.5" strokeWidth={2.5} />
            </span>
            Dodaj punkt
          </button>
        )
      )}
    </div>
  );
}

function TypePicker({ value, onChange }: { value: AgendaItemType; onChange: (t: AgendaItemType) => void }) {
  return (
    <div role="radiogroup" aria-label="Rodzaj punktu" className="flex flex-wrap gap-1.5">
      {(Object.entries(ITEM_TYPE_LABELS) as [AgendaItemType, string][]).map(([t, label]) => (
        <button key={t} type="button" role="radio" aria-checked={value === t} onClick={() => onChange(t)}
          className={clsx('press h-9 rounded-full px-3.5 text-[13px] font-medium',
            value === t ? 'bg-indigo-600 text-white' : 'bg-zinc-800 text-zinc-400 hover:text-zinc-200')}>
          {label}
        </button>
      ))}
    </div>
  );
}

/** Title, kind and place of an item. A new title or kind goes back to the KR, a new place doesn't. */
function ItemEditor({ item, first, last, busy, onMove, onSave, onCancel }: {
  item: AgendaItem; first: boolean; last: boolean; busy: boolean;
  onMove: (by: 1 | -1) => void; onSave: (title: string, type: AgendaItemType) => void; onCancel: () => void;
}) {
  const [title, setTitle] = useState(item.title);
  const [type, setType] = useState(item.item_type);
  const small = 'press flex h-10 items-center justify-center gap-1.5 rounded-xl border border-zinc-700 px-3 text-[14px] text-zinc-200 hover:border-zinc-500 disabled:opacity-40';
  return (
    <form onSubmit={(e) => { e.preventDefault(); if (title.trim() && !busy) onSave(title.trim(), type); }} className="mb-3 space-y-3">
      <label htmlFor={`title-${item.id}`} className="sr-only">Tytuł punktu</label>
      <textarea id={`title-${item.id}`} rows={2} value={title} onChange={(e) => setTitle(e.target.value.replace(/\n/g, ' '))} autoFocus
        className="w-full rounded-xl border border-zinc-700 bg-zinc-800/80 px-3 py-2 text-[16px] leading-snug text-zinc-100 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/30" />
      <TypePicker value={type} onChange={setType} />
      <div className="grid grid-cols-2 gap-2">
        <button type="button" onClick={() => onMove(-1)} disabled={busy || first} className={small}><ArrowUp className="h-4 w-4" /> Wyżej</button>
        <button type="button" onClick={() => onMove(1)} disabled={busy || last} className={small}><ArrowDown className="h-4 w-4" /> Niżej</button>
        <button type="button" onClick={onCancel} className={small}>Zamknij</button>
        <button type="submit" disabled={busy || !title.trim()}
          className="press h-10 rounded-xl bg-indigo-600 text-[14px] font-semibold text-white hover:bg-indigo-500 disabled:opacity-40">{busy ? 'Zapisywanie…' : 'Zapisz'}</button>
      </div>
    </form>
  );
}

/** Jawne / tajne, announced with the agenda. null = not set yet (chosen when opening). */
function VoteTypePicker({ value, onChange }: { value: VoteType | null; onChange: (v: VoteType) => void }) {
  return (
    <div role="radiogroup" aria-label="Rodzaj głosowania" className="mt-2 inline-grid grid-cols-2 rounded-xl bg-zinc-950/60 p-1 ring-1 ring-zinc-800">
      {([['open', 'Jawne'], ['secret', 'Tajne']] as const).map(([v, l]) => (
        <button key={v} type="button" role="radio" aria-checked={value === v} onClick={() => onChange(v)}
          className={clsx('press h-8 rounded-lg px-3.5 text-[13px] font-medium',
            value === v ? 'bg-zinc-700/80 text-zinc-50 shadow-sm' : 'text-zinc-400 hover:text-zinc-200')}>
          {l}
        </button>
      ))}
    </div>
  );
}

/** The question put to the vote; saved when the field loses focus. */
function QuestionEditor({ value, onSave }: { value: string; onSave: (q: string) => void }) {
  const [q, setQ] = useState(value);
  return (
    <textarea value={q} onChange={(e) => setQ(e.target.value)} onBlur={() => onSave(q)} rows={2} maxLength={500}
      aria-label="Pytanie do głosowania" placeholder="Pytanie do głosowania (opcjonalnie)"
      className="mt-2 w-full rounded-xl border border-zinc-700 bg-zinc-800/60 px-3 py-2 text-[15px] text-zinc-100 placeholder-zinc-600 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/30" />
  );
}

/** Draft text of the resolution / opinion: § 1 of the resolution created on adoption. */
function DraftEditor({ value, opinion, onSave }: { value: string; opinion: boolean; onSave: (t: string) => void }) {
  const [t, setT] = useState(value);
  return (
    <textarea value={t} onChange={(e) => setT(e.target.value)} onBlur={() => onSave(t)} rows={3} maxLength={20000}
      aria-label={opinion ? 'Treść opinii' : 'Projekt uchwały'}
      placeholder={opinion ? 'Treść opinii (trafi do uchwały po przyjęciu)' : 'Projekt uchwały: treść § 1 (trafi do uchwały po przyjęciu)'}
      className="mt-2 w-full rounded-xl border border-zinc-700 bg-zinc-800/60 px-3 py-2 text-[14px] leading-relaxed text-zinc-100 placeholder-zinc-600 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/30" />
  );
}

/**
 * Where an item stands with the Komisja Rewizyjna (migration 048). Councillors
 * never get pending/rejected items (RLS); the chair sees the state and the
 * KR's note, a KR member approves or rejects right here.
 */
function Approval({ item, canReview, busy, onReview }: {
  item: AgendaItem; canReview: boolean; busy: boolean; onReview: (approve: boolean) => void;
}) {
  if (item.approval_status === 'approved' || !item.approval_status) return null;
  const rejected = item.approval_status === 'rejected';
  return (
    <div className={clsx('mt-2 rounded-xl px-3 py-2 text-[13px] ring-1',
      rejected ? 'bg-red-950/20 text-red-300 ring-red-900/60' : 'bg-amber-950/20 text-amber-200 ring-amber-800/60')}>
      <div className="flex items-center gap-1.5 font-medium">
        {rejected ? <X className="h-3.5 w-3.5" /> : <Clock className="h-3.5 w-3.5" />}
        {rejected ? 'Odrzucone przez Komisję Rewizyjną' : 'Czeka na akceptację Komisji Rewizyjnej'}
      </div>
      {rejected && item.approval_note && <p className="mt-1 text-zinc-300">Uwaga KR: {item.approval_note}</p>}
      {!canReview && (
        <p className="mt-0.5 text-[12px] text-zinc-500">
          {rejected ? 'Popraw punkt, wróci do KR. ' : ''}Radni zobaczą ten punkt po akceptacji.
        </p>
      )}
      {canReview && (
        <div className="mt-2 flex flex-wrap gap-2">
          <button onClick={() => onReview(true)} disabled={busy}
            className="press inline-flex h-9 items-center gap-1.5 rounded-xl bg-emerald-600 px-3 text-[13px] font-semibold text-white hover:bg-emerald-500 disabled:opacity-50">
            <Check className="h-3.5 w-3.5" /> Akceptuj
          </button>
          <button onClick={() => onReview(false)} disabled={busy}
            className="press inline-flex h-9 items-center gap-1.5 rounded-xl border border-red-800/70 px-3 text-[13px] font-medium text-red-300 hover:bg-red-950/30 disabled:opacity-50">
            <X className="h-3.5 w-3.5" /> Odrzuć z uwagą
          </button>
        </div>
      )}
    </div>
  );
}
