'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { FileText } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { RESOLUTION_STATUS } from '@/lib/resolution';
import type { ResolutionStatus } from '@/types/database';

type Found = { id: string; signature: string; title: string; status: ResolutionStatus };

/** Earlier resolutions like the title being typed (migration 060), so nobody votes on the same thing twice. */
export function SimilarResolutions({ title }: { title: string }) {
  const { org } = useParams<{ org: string }>();
  const [found, setFound] = useState<Found[]>([]);
  const query = title.trim();
  const enough = query.length >= 4;

  useEffect(() => {
    if (!enough) return;
    let live = true;
    const timer = setTimeout(async () => {
      const { data } = await createClient().rpc('find_resolutions', { p_slug: org, p_query: query, p_limit: 3 });
      if (live) setFound((data as Found[] | null) ?? []);
    }, 400);
    return () => { live = false; clearTimeout(timer); };
  }, [org, query, enough]);

  if (!enough || !found.length) return null;
  return (
    <div role="status" className="rounded-xl bg-amber-950/20 p-3 ring-1 ring-amber-800/50">
      <p className="px-1 text-[13px] font-medium text-amber-300">Podobne uchwały już są</p>
      {found.map((r) => (
        <Link key={r.id} href={`/${org}/resolutions/${r.id}`} target="_blank"
          className="press mt-1 flex items-start gap-2 rounded-lg px-1 py-1.5 text-[14px] text-zinc-200 hover:bg-zinc-800/40">
          <FileText className="mt-0.5 h-4 w-4 shrink-0 text-zinc-500" />
          <span className="min-w-0 [overflow-wrap:anywhere]">{r.title} <span className="text-zinc-500">({r.signature}, {RESOLUTION_STATUS[r.status].label.toLowerCase()})</span></span>
        </Link>
      ))}
    </div>
  );
}
