'use client';

import { useState } from 'react';
import Link from 'next/link';
import { ChevronRight, Footprints, X } from 'lucide-react';
import { finishIntro } from '@/lib/intro';

export function IntroCard({ org }: { org: string }) {
  const [hidden, setHidden] = useState(false);
  if (hidden) return null;
  return (
    <div className="mb-6 flex items-center rounded-2xl border border-zinc-800 bg-zinc-900/50">
      <Link href={`/${org}/start`} className="press group flex min-w-0 flex-1 items-center gap-3 rounded-2xl py-3.5 pl-4">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-indigo-600 text-white"><Footprints className="h-5 w-5" /></span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1 text-[15px] font-medium text-zinc-100">Pierwsze kroki <ChevronRight className="h-4 w-4 text-zinc-500 transition-transform group-hover:translate-x-0.5" aria-hidden /></span>
          <span className="block text-[13px] text-zinc-400">Trzy ekrany i głosowanie na próbę.</span>
        </span>
      </Link>
      <button onClick={() => { setHidden(true); void finishIntro(); }} aria-label="Ukryj pierwsze kroki"
        className="press m-1.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-zinc-500 hover:text-zinc-300"><X className="h-4 w-4" /></button>
    </div>
  );
}
