'use client';

import { EmptyIcon } from '@/components/ui/empty-icon';
import { useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { format } from 'date-fns';
import { pl } from 'date-fns/locale';
import { clsx } from 'clsx';
import { Check, ChevronLeft, Eye, FileDown, Mic, Pencil, RefreshCw, ScrollText, Sparkles } from 'lucide-react';
import type { ProtocolStatus } from '@/types/database';
import { runAiStream } from '@/lib/ai';
import { PL_TZ } from '@/lib/dates';
import { createClient } from '@/lib/supabase/client';
import { MarkdownDoc } from '@/components/markdown-doc';
import { generateProtocol, saveProtocol } from './actions';

const STATUS_LABEL: Record<ProtocolStatus, string> = {
  draft: 'Szkic', review: 'W recenzji', approved: 'Zatwierdzony', published: 'Opublikowany',
};
const STATUSES = Object.keys(STATUS_LABEL) as ProtocolStatus[];

/** One agenda item as the protokolant sees it: the facts the app knows + their notes. */
export type ItemFacts = { id: string; title: string; notes: string; speakers: string[]; facts: string[] };

export function ProtocolEditor({
  org, orgId, sessionId, sessionTitle, sessionLive, canEdit, items, initialBody, initialStatus, generatedAt, aiEnabled, transcribeEnabled,
  aiProcessor, transcribeProcessor,
}: {
  orgId: string;
  org: string;
  sessionId: string;
  sessionTitle: string;
  sessionLive: boolean;
  canEdit: boolean;
  items: ItemFacts[];
  initialBody: string | null;
  initialStatus: ProtocolStatus;
  generatedAt: string | null;
  aiEnabled: boolean;
  transcribeEnabled: boolean;
  /** Outside company that gets the data, null when self-hosted. */
  aiProcessor: string | null;
  transcribeProcessor: string | null;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [body, setBody] = useState(initialBody ?? '');
  const [hasProtocol, setHasProtocol] = useState(initialBody !== null);
  const [status, setStatus] = useState<ProtocolStatus>(initialStatus);
  const [mode, setMode] = useState<'preview' | 'edit'>('preview');
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [transcribing, setTranscribing] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);

  const polishWithAi = async () => {
    if (!body.trim() || !confirm('Przepuścić protokół przez AI? Wynik zastąpi obecną treść (możesz cofnąć nie zapisując).')) return;
    const input = body;
    setAiBusy(true); setMsg(null); setBody(''); setMode('edit');
    const res = await runAiStream('polish', input, (d) => setBody((b) => b + d));
    if (res.error) { setBody(input); setMsg(res.error); }
    else { setSaved(false); setMsg('AI sformatowało protokół, sprawdź i zapisz.'); }
    setAiBusy(false);
  };

  const transcribe = async (file: File) => {
    if (file.size > 25 * 1024 * 1024) { setMsg('Nagranie ma ponad 25 MB. Podziel je albo zapisz w niższej jakości (np. mp3 64 kbps).'); return; }
    setTranscribing(true); setMsg(null);
    try {
      // Straight to the private bucket (migration 049): a function request body is capped at ~4.5 MB.
      const ext = (file.name.split('.').pop() || 'webm').toLowerCase().replace(/[^a-z0-9]/g, '');
      const path = `${orgId}/${sessionId}/${crypto.randomUUID()}.${ext}`;
      const { error: upErr } = await createClient().storage.from('recordings')
        .upload(path, file, { contentType: file.type || undefined, upsert: false });
      if (upErr) { setMsg('Nie udało się wysłać nagrania. Sprawdź format (mp3, m4a, wav, webm, ogg).'); return; }
      const res = await fetch('/api/transcribe', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId, path }),
      });
      const data = await res.json();
      if (!res.ok) { setMsg(data.error ?? 'Nie udało się przetranskrybować.'); return; }
      setBody((b) => `${b}\n\n${(data.text as string).trim()}`.trim());
      setSaved(false); setMode('edit');
      setMsg('Dodano transkrypcję na końcu, sprawdź i zapisz.');
    } catch {
      setMsg('Błąd sieci podczas transkrypcji.');
    } finally {
      setTranscribing(false);
    }
  };

  const compose = () => {
    if (hasProtocol && !confirm('Złożyć protokół od nowa z danych posiedzenia? Notatki do punktów zostaną, ręczne zmiany w treści dokumentu zastąpi nowa wersja.')) return;
    setError(null); setSaved(false);
    startTransition(async () => {
      const res = await generateProtocol(org, sessionId);
      if (res.error) { setError(res.error); return; }
      if (res.body !== undefined) { setBody(res.body); setStatus('draft'); setHasProtocol(true); setMode('preview'); }
      router.refresh();
    });
  };

  const save = () => {
    setError(null); setSaved(false);
    startTransition(async () => {
      const res = await saveProtocol(org, sessionId, body, status);
      if (res.error) { setError(res.error); return; }
      setSaved(true);
      router.refresh();
    });
  };

  return (
    <div>
      <Link href={`/${org}/sessions/${sessionId}`}
        className="press -ml-2 mb-3 inline-flex h-9 max-w-full items-center gap-0.5 rounded-xl pl-1 pr-3 text-[15px] text-indigo-300 hover:bg-zinc-800/40">
        <ChevronLeft className="h-5 w-5 shrink-0" /> <span className="truncate">{sessionTitle}</span>
      </Link>

      <div className="mb-6">
        <div className="flex items-start justify-between gap-3">
          <h1 className="text-[22px] font-semibold tracking-tight text-zinc-50">Protokół</h1>
          {hasProtocol && (
            <Link href={`/${org}/sessions/${sessionId}/protocol/print`}
              className="press flex h-10 shrink-0 items-center gap-1.5 rounded-xl border border-zinc-700 px-3.5 text-sm font-medium text-zinc-200 hover:border-zinc-500">
              <FileDown className="h-4 w-4" /> PDF
            </Link>
          )}
        </div>
        {generatedAt && (
          <p className="mt-1 text-[13px] text-zinc-500">
            Złożony z danych {format(new Date(generatedAt), "d MMMM yyyy, 'godz.' HH:mm", { locale: pl, in: PL_TZ })} · {STATUS_LABEL[status].toLowerCase()}
          </p>
        )}
      </div>

      {error && <p role="alert" className="mb-4 rounded-xl border border-red-900/60 bg-red-950/30 px-3.5 py-2.5 text-sm text-red-300">{error}</p>}
      {msg && <p className="mb-4 rounded-xl bg-zinc-900/60 px-3.5 py-2.5 text-[13px] text-zinc-300 ring-1 ring-zinc-800">{msg}</p>}

      {/* 1. Notes per agenda item - kept on the items, so composing again never loses them */}
      {canEdit && items.length > 0 && (
        <section className="mb-8">
          <h2 className="mb-1 text-[13px] font-medium uppercase tracking-wide text-zinc-500">Przebieg obrad: notatki do punktów</h2>
          <p className="mb-3 text-[13px] text-zinc-500">
            {sessionLive ? 'Możesz notować na bieżąco w trakcie obrad. ' : ''}Każda notatka zapisuje się po wyjściu z pola i trafia do protokołu przy swoim punkcie.
          </p>
          <div className="space-y-2.5">
            {items.map((item, idx) => <ItemNotes key={item.id} idx={idx} item={item} />)}
          </div>
        </section>
      )}

      {/* 2. The document */}
      <section>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-[13px] font-medium uppercase tracking-wide text-zinc-500">Dokument</h2>
          {canEdit && hasProtocol && (
            <div role="tablist" aria-label="Widok dokumentu" className="grid grid-cols-2 rounded-xl bg-zinc-900 p-1 ring-1 ring-zinc-800">
              {([['preview', 'Podgląd', Eye], ['edit', 'Edycja', Pencil]] as const).map(([m, l, Icon]) => (
                <button key={m} role="tab" aria-selected={mode === m} onClick={() => setMode(m)}
                  className={clsx('flex h-8 items-center justify-center gap-1.5 rounded-lg px-3 text-[13px] font-medium transition-colors',
                    mode === m ? 'bg-zinc-700/80 text-zinc-50 shadow-sm' : 'text-zinc-400 hover:text-zinc-200')}>
                  <Icon className="h-3.5 w-3.5" /> {l}
                </button>
              ))}
            </div>
          )}
        </div>

        {canEdit && (
          <div className="mb-3 flex flex-wrap gap-2">
            <button onClick={compose} disabled={isPending}
              className={clsx('press flex h-10 items-center gap-1.5 rounded-xl px-3.5 text-[13px] font-medium disabled:opacity-50',
                hasProtocol ? 'border border-zinc-700 text-zinc-200 hover:border-zinc-500' : 'bg-indigo-600 font-semibold text-white hover:bg-indigo-500')}>
              <RefreshCw className={clsx('h-4 w-4', isPending && 'animate-spin')} /> {hasProtocol ? 'Złóż ponownie z danych' : 'Złóż protokół z danych'}
            </button>
            {hasProtocol && aiEnabled && (
              <button onClick={polishWithAi} disabled={isPending || aiBusy}
                className="press flex h-10 items-center gap-1.5 rounded-xl border border-indigo-800/70 bg-indigo-950/30 px-3.5 text-[13px] font-medium text-indigo-300 hover:bg-indigo-950/60 disabled:opacity-50">
                <Sparkles className="h-4 w-4" /> {aiBusy ? 'AI pracuje…' : 'Ulepsz (AI)'}
              </button>
            )}
            {hasProtocol && transcribeEnabled && (
              <label className={clsx('press flex h-10 cursor-pointer items-center gap-1.5 rounded-xl border border-zinc-700 px-3.5 text-[13px] font-medium text-zinc-200 hover:border-zinc-500',
                transcribing && 'pointer-events-none opacity-50')}>
                <Mic className="h-4 w-4" /> {transcribing ? 'Transkrybuję…' : 'Wgraj nagranie (do 25 MB)'}
                <input type="file" accept="audio/*" className="hidden" disabled={transcribing}
                  onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void transcribe(f); }} />
              </label>
            )}
            {hasProtocol && (transcribeEnabled || (aiEnabled && aiProcessor)) && (
              <p className="w-full text-[13px] leading-relaxed text-zinc-500">
                {transcribeEnabled && 'Wgrywaj tylko nagrania, o których uczestnicy wiedzą. Plik usuwamy po transkrypcji. '}
                {transcribeEnabled && transcribeProcessor && `Nagranie trafia do zewnętrznej firmy ${transcribeProcessor}. `}
                {aiEnabled && aiProcessor && `„Ulepsz (AI)” wysyła treść protokołu do zewnętrznej firmy ${aiProcessor}.`}
              </p>
            )}
          </div>
        )}

        {!hasProtocol ? (
          <div className="rounded-2xl border border-dashed border-zinc-800 px-6 py-12 text-center">
            <EmptyIcon icon={ScrollText} />
            <p className="mt-3 text-[15px] text-zinc-300">Protokołu jeszcze nie ma</p>
            <p className="mx-auto mt-1 max-w-md text-[13px] text-zinc-500">
              {canEdit
                ? 'Złóż go z danych: obecność, kworum, kto zabierał głos, Twoje notatki, wyniki głosowań, wnioski formalne i podjęte uchwały uzupełnią się same.'
                : 'Pojawi się tutaj, gdy będzie gotowy.'}
            </p>
          </div>
        ) : canEdit && mode === 'edit' ? (
          <textarea value={body} onChange={(e) => { setBody(e.target.value); setSaved(false); }}
            spellCheck={false} aria-label="Treść protokołu"
            className="h-[65vh] w-full rounded-2xl border border-zinc-800 bg-zinc-900/60 p-4 font-mono text-[14px] leading-relaxed text-zinc-200 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/30" />
        ) : (
          <div className="theme-fixed rounded-2xl bg-white p-6 text-[15px] leading-relaxed text-zinc-900 shadow-sm ring-1 ring-zinc-200 sm:p-10">
            <MarkdownDoc source={body} />
          </div>
        )}

        {canEdit && hasProtocol && (
          <div className="mt-4 space-y-3 rounded-2xl border border-zinc-800 bg-zinc-900/50 p-4">
            <div className="px-1 text-[13px] font-medium text-zinc-400">Status</div>
            <div role="radiogroup" aria-label="Status protokołu" className="grid grid-cols-2 gap-1 rounded-xl bg-zinc-950/60 p-1 ring-1 ring-zinc-800 sm:grid-cols-4">
              {STATUSES.map((s) => (
                <button key={s} type="button" role="radio" aria-checked={status === s} onClick={() => { setStatus(s); setSaved(false); }}
                  className={clsx('h-10 rounded-lg text-[14px] font-medium transition-colors',
                    status === s ? 'bg-zinc-700/80 text-zinc-50 shadow-sm' : 'text-zinc-400 hover:text-zinc-200')}>
                  {STATUS_LABEL[s]}
                </button>
              ))}
            </div>
            <p className="px-1 text-[13px] text-zinc-500">
              {status === 'draft' || status === 'review' ? 'Rada jeszcze go nie widzi. Pokaże się jej ze statusem „Zatwierdzony” albo „Opublikowany”.' : 'Po zapisaniu zobaczy go cała rada.'}
            </p>
            <button disabled={isPending} onClick={save}
              className="press flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 text-[15px] font-semibold text-white hover:bg-indigo-500 disabled:opacity-50">
              {saved ? <><Check className="h-4 w-4" /> Zapisano</> : isPending ? 'Zapisywanie…' : 'Zapisz protokół'}
            </button>
          </div>
        )}
      </section>
    </div>
  );
}

/** Notes for one agenda item, saved on blur through set_item_notes (migration 062). */
function ItemNotes({ idx, item }: { idx: number; item: ItemFacts }) {
  const [notes, setNotes] = useState(item.notes);
  const [savedNotes, setSavedNotes] = useState(item.notes);
  const [state, setState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');

  const save = async () => {
    if (notes === savedNotes) return;
    setState('saving');
    const { error } = await createClient().rpc('set_item_notes', { p_item_id: item.id, p_notes: notes });
    if (error) { setState('error'); return; }
    setSavedNotes(notes);
    setState('saved');
  };

  return (
    <div className="rounded-2xl border border-zinc-800 bg-zinc-900/50 p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="text-[15px] font-medium text-zinc-100">{idx + 1}. {item.title}</div>
        <span className={clsx('shrink-0 text-[12px]',
          state === 'error' ? 'text-red-400' : state === 'saved' ? 'text-emerald-400' : 'text-zinc-500')}>
          {state === 'saving' ? 'Zapisywanie…' : state === 'saved' ? 'Zapisano' : state === 'error' ? 'Nie zapisano, spróbuj ponownie' : ''}
        </span>
      </div>
      {(item.speakers.length > 0 || item.facts.length > 0) && (
        <div className="mt-1.5 space-y-0.5 text-[13px] text-zinc-500">
          {item.speakers.length > 0 && <div>Głos zabrali: {item.speakers.join(', ')}</div>}
          {item.facts.map((f, i) => <div key={i}>{f}</div>)}
        </div>
      )}
      <textarea value={notes} onChange={(e) => { setNotes(e.target.value); if (state !== 'idle') setState('idle'); }} onBlur={save}
        rows={3} maxLength={20000} aria-label={`Notatki: ${item.title}`}
        placeholder="Przebieg dyskusji, ustalenia, kto co zgłosił…"
        className="mt-2.5 w-full rounded-xl border border-zinc-700 bg-zinc-800/60 px-3 py-2 text-[15px] leading-relaxed text-zinc-100 placeholder-zinc-600 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/30" />
    </div>
  );
}
