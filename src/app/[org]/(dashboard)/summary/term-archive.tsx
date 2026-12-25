'use client';

import { useState } from 'react';
import { FolderArchive } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { buildTermArchive } from '@/lib/term-archive';
import { downloadBlob } from '@/lib/download';

/** Everything the term leaves behind, in one ZIP for the archive or the next council. */
export function TermArchive({ orgName, term }: { orgName: string; term: { id: string; label: string } }) {
  const [progress, setProgress] = useState<{ done: number; all: number } | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const make = async () => {
    setMessage(null);
    setProgress({ done: 0, all: 0 });
    try {
      const { blob, name } = await buildTermArchive(createClient(), term, orgName, (done, all) => setProgress({ done, all }));
      downloadBlob(blob, name);
      setMessage({ ok: true, text: `Gotowe: ${name}` });
    } catch (e) {
      console.error('term archive', e);
      const bad = /^docx:(.*)$/.exec((e as Error).message)?.[1];
      setMessage({ ok: false, text: bad ? `Nie udało się pobrać: ${bad}. Teczka nie powstała, spróbuj ponownie.` : 'Nie udało się zebrać teczki. Sprawdź połączenie i spróbuj ponownie.' });
    }
    setProgress(null);
  };

  return (
    <section className="mt-10">
      <h2 className="mb-2.5 text-[13px] font-medium uppercase tracking-wide text-zinc-500">Teczka kadencji</h2>
      <div className="rounded-2xl border border-zinc-800 bg-zinc-900/50 p-4 sm:p-5">
        <p className="text-[15px] leading-relaxed text-zinc-300">Jeden plik ZIP dla archiwum albo następnej rady: uchwały w Wordzie, protokoły, lista obecności i wyniki głosowań.</p>
        <p className="mt-1 text-[13px] text-zinc-500">W środku są nazwiska i protokoły robocze, więc nie wrzucaj go publicznie.</p>
        <button onClick={make} disabled={!!progress}
          className="press mt-4 inline-flex h-11 items-center gap-2 rounded-xl border border-zinc-700 px-4 text-[14px] font-medium text-zinc-200 hover:border-zinc-500 disabled:opacity-60">
          <FolderArchive className="h-4 w-4" />
          {!progress ? 'Pobierz teczkę' : progress.all ? `Zbieram uchwały: ${progress.done} z ${progress.all}` : 'Zbieram dane…'}
        </button>
        {progress && progress.all > 0 && (
          <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-zinc-800" aria-hidden>
            <div className="h-full origin-left rounded-full bg-indigo-500 transition-transform duration-300" style={{ transform: `scaleX(${progress.done / progress.all})` }} />
          </div>
        )}
        {message && <p role={message.ok ? 'status' : 'alert'} className={`rise mt-3 text-[14px] [overflow-wrap:anywhere] ${message.ok ? 'text-emerald-300' : 'text-red-400'}`}>{message.text}</p>}
      </div>
    </section>
  );
}
