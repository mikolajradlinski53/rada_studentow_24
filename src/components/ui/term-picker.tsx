import Link from 'next/link';
import { clsx } from 'clsx';
import type { TermRow } from '@/lib/terms';

/** Switches a list between terms; nothing to show while there is only one. */
export function TermPicker({ path, terms, current }: { path: string; terms: TermRow[]; current: string }) {
  if (terms.length < 2) return null;
  return (
    <nav aria-label="Kadencja" className="mb-4 flex flex-wrap gap-1.5">
      {terms.map((t) => (
        <Link key={t.id} href={t.is_active ? path : `${path}?kadencja=${t.id}`} aria-current={t.id === current ? 'page' : undefined}
          className={clsx('press flex h-9 items-center rounded-full px-3.5 text-[13px] font-medium',
            t.id === current ? 'bg-indigo-600 text-white' : 'bg-zinc-800 text-zinc-400 hover:text-zinc-200')}>
          {t.label}
        </Link>
      ))}
    </nav>
  );
}
