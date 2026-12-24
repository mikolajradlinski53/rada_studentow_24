'use client';

import { useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Check, ExternalLink } from 'lucide-react';
import type { PortalSection as Section } from '@/types/database';
import { updatePortal } from './actions';
import { ModuleRow } from './branding-section';

const ROWS: { key: Section; label: string; hint: string }[] = [
  { key: 'sittings', label: 'Posiedzenia', hint: 'Terminy, zatwierdzony porządek obrad i ogłoszone wyniki' },
  { key: 'members', label: 'Skład rady', hint: 'Imiona, nazwiska i funkcje, bez adresów e-mail' },
  { key: 'protocols', label: 'Protokoły', hint: 'Tylko ze statusem „Opublikowany”. Jest w nich, kto był obecny i kto jak głosował jawnie. Wymaga włączonych posiedzeń.' },
  { key: 'petitions', label: 'Petycje', hint: 'Studenci piszą petycje i anonimowo je popierają. Każdą zatwierdza najpierw przewodniczący lub administrator.' },
];

/** What students see without signing in (migration 059). Everything starts off. */
export function PortalSection({ slug, initial }: { slug: string; initial: Section[] }) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [sections, setSections] = useState<Section[]>(initial);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const toggle = (key: Section) => {
    setSaved(false);
    setSections((cur) => cur.includes(key)
      ? cur.filter((s) => s !== key && !(key === 'sittings' && s === 'protocols'))
      : [...cur, key]);
  };
  const save = () => {
    const added = ROWS.filter((r) => sections.includes(r.key) && !initial.includes(r.key));
    if (added.length && !confirm(`Każdy w internecie zobaczy: ${added.map((r) => r.label.toLowerCase()).join(', ')}. Opublikować?`)) return;
    setError(null);
    startTransition(async () => {
      const res = await updatePortal(slug, sections);
      if (res.error) setError(res.error);
      else { setSaved(true); router.refresh(); }
    });
  };

  return (
    <section>
      <h2 className="mb-2.5 text-[13px] font-medium uppercase tracking-wide text-zinc-500">Publiczna strona rady</h2>
      <div className="space-y-4 rounded-2xl border border-zinc-800 bg-zinc-900/50 p-4 sm:p-5">
        <p className="px-1 text-[13px] leading-relaxed text-zinc-500">
          Strona dla studentów, bez logowania. Pokazuje opublikowane uchwały i to, co włączysz niżej. Gdy wszystko jest wyłączone, strony nie ma.
        </p>
        <div className="overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-950/40">
          {ROWS.map((r) => (
            <ModuleRow key={r.key} label={r.label} hint={r.hint} checked={sections.includes(r.key)}
              disabled={r.key === 'protocols' && !sections.includes('sittings')} onChange={() => toggle(r.key)} />
          ))}
        </div>
        {error && <p role="alert" className="px-1 text-sm text-red-400">{error}</p>}
        <button disabled={isPending} onClick={save}
          className="press flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 text-[15px] font-semibold text-white hover:bg-indigo-500 disabled:opacity-50">
          {saved ? <><Check className="h-4 w-4" /> Zapisano</> : isPending ? 'Zapisywanie…' : 'Zapisz stronę'}
        </button>
        {initial.length > 0 && (
          <Link href={`/${slug}/portal`} target="_blank"
            className="press flex h-11 items-center justify-center gap-2 rounded-xl border border-zinc-700 text-[14px] font-medium text-zinc-200 hover:border-zinc-500">
            <ExternalLink className="h-4 w-4" /> Otwórz stronę rady
          </Link>
        )}
      </div>
    </section>
  );
}
