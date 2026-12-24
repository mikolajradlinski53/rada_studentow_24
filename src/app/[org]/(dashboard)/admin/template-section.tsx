'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { FileDown, Upload } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { TEMPLATE_FIELDS } from '@/lib/template-fields';

/** The organisation's own Word template for resolutions (migration 056). */
export function TemplateSection({ slug, orgId, uploadedAt }: { slug: string; orgId: string; uploadedAt: string | null }) {
  const router = useRouter();
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const upload = async (file: File) => {
    setBusy(true); setMessage(null);
    const form = new FormData();
    form.set('org', slug); form.set('file', file);
    const res = await fetch('/api/resolution-template', { method: 'POST', body: form }).catch(() => null);
    const error = res?.ok ? null : ((await res?.json().catch(() => null)) as { error?: string } | null)?.error ?? 'Nie udało się wgrać szablonu.';
    setBusy(false);
    setMessage(error ? { ok: false, text: error } : { ok: true, text: 'Szablon działa. Przycisk „Word” przy uchwałach już go używa.' });
    if (!error) router.refresh();
  };
  const remove = async () => {
    if (!confirm('Usunąć Wasz szablon? Uchwały będą się pobierać w szablonie domyślnym.')) return;
    setBusy(true); setMessage(null);
    const { data, error } = await createClient().storage.from('templates').remove([`${orgId}/uchwala.docx`]);
    setBusy(false);
    setMessage(error || !data?.length ? { ok: false, text: 'Nie udało się usunąć szablonu.' } : null);
    router.refresh();
  };

  const button = 'press flex h-10 items-center gap-1.5 rounded-xl border border-zinc-700 px-3.5 text-[13px] font-medium text-zinc-200 hover:border-zinc-500 disabled:opacity-50';
  return (
    <section>
      <h2 className="mb-2.5 text-[13px] font-medium uppercase tracking-wide text-zinc-500">Szablon uchwały (Word)</h2>
      <div className="space-y-4 rounded-2xl border border-zinc-800 bg-zinc-900/50 p-4 sm:p-5">
        <div>
          <p className="text-[15px] text-zinc-100">{uploadedAt ? `Wasz szablon, wgrany ${uploadedAt}` : 'Szablon domyślny'}</p>
          <p className="mt-1 text-[13px] leading-relaxed text-zinc-500">
            Pobierz przykład, dodaj w Wordzie nagłówek, logo i czcionki, a potem wgraj go tutaj. Pola w nawiasach { '{ }' } aplikacja zamieni na dane uchwały.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <a href="/api/resolution-template" download className={button}><FileDown className="h-4 w-4" /> Pobierz przykład</a>
          <input ref={fileRef} type="file" accept=".docx" className="hidden" aria-label="Plik szablonu"
            onChange={(e) => { const f = e.target.files?.[0]; if (f) void upload(f); e.target.value = ''; }} />
          <button type="button" onClick={() => fileRef.current?.click()} disabled={busy} className={button}>
            <Upload className="h-4 w-4" /> {busy ? 'Chwila…' : 'Wgraj szablon'}
          </button>
          {uploadedAt && <button type="button" onClick={remove} disabled={busy} className={button}>Usuń szablon</button>}
        </div>
        {message && <p role={message.ok ? 'status' : 'alert'} className={message.ok ? 'text-sm text-emerald-300' : 'text-sm text-red-400'}>{message.text}</p>}
        <details className="text-[13px] text-zinc-400">
          <summary className="press cursor-pointer py-1 font-medium text-zinc-300">Lista pól</summary>
          <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
            {Object.entries(TEMPLATE_FIELDS).map(([name, meaning]) => (
              <div key={name} className="contents"><dt className="font-mono text-zinc-200">{`{${name}}`}</dt><dd>{meaning}</dd></div>
            ))}
          </dl>
        </details>
      </div>
    </section>
  );
}
