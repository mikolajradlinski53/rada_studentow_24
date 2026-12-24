'use client';

import { useState, useTransition } from 'react';
import { Check, ThumbsUp } from 'lucide-react';
import { supportPetition } from '../actions';

export function SupportButton({ slug, id, supported }: { slug: string; id: string; supported: boolean }) {
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  if (supported) return <p className="mt-3 flex items-center gap-2 text-[15px] text-emerald-300"><Check className="h-5 w-5" /> Popierasz tę petycję</p>;
  return (
    <>
      <button type="button" disabled={isPending}
        onClick={() => { setError(null); startTransition(async () => { const res = await supportPetition(slug, id); if (res.error) setError(res.error); }); }}
        className="press mt-3 inline-flex h-12 items-center gap-2 rounded-xl bg-indigo-600 px-6 text-[15px] font-semibold text-white hover:bg-indigo-500 disabled:opacity-50">
        <ThumbsUp className="h-4 w-4" /> {isPending ? 'Zapisywanie…' : 'Popieram'}
      </button>
      {error && <p role="alert" className="mt-2 text-sm text-red-400">{error}</p>}
    </>
  );
}
