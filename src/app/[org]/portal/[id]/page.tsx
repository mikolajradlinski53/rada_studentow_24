import { notFound } from 'next/navigation';
import Link from 'next/link';
import { ChevronLeft, FileText, MapPin, Radio } from 'lucide-react';
import { createServerSupabase } from '@/lib/supabase/server';
import { MarkdownDoc } from '@/components/markdown-doc';
import { PublicResult, voteTitle, type PublicVoteResult } from '@/components/session/public-result';
import { PublicShell } from '@/components/ui/public-shell';
import { plLong } from '@/lib/dates';
import type { SessionStatus } from '@/types/database';

type Result = PublicVoteResult & { item: string | null; resolution: { id: string; signature: string } | null };
/** public_sitting() (migration 059). */
type Sitting = {
  name: string; title: string; at: string; status: SessionStatus; location: string | null; stream: boolean;
  agenda: { id: string; title: string }[]; results: Result[]; protocol: string | null;
};

/** One sitting for everyone: agenda, announced results, published protocol. */
export default async function PublicSittingPage({ params }: { params: Promise<{ org: string; id: string }> }) {
  const { org: slug, id } = await params;
  const supabase = await createServerSupabase();
  const { data } = await supabase.rpc('public_sitting', { p_slug: slug, p_session_id: id });
  const s = data as Sitting | null;
  if (!s) notFound();
  const others = s.results.filter((r) => !r.item);

  return (
    <PublicShell orgName={s.name} slug={slug} home="portal">
      <Link href={`/${slug}/portal`}
        className="press -ml-2 mb-3 inline-flex h-9 items-center gap-0.5 rounded-xl pl-1 pr-3 text-[15px] text-indigo-300 hover:bg-zinc-800/40">
        <ChevronLeft className="h-5 w-5" /> Strona rady
      </Link>
      <h1 className="text-[24px] font-semibold leading-tight tracking-tight text-zinc-50 [overflow-wrap:anywhere]">{s.title}</h1>
      <p className="mt-1 text-[15px] text-zinc-500">{plLong(new Date(s.at))}</p>
      {s.status === 'cancelled' && (
        <p className="mt-3 rounded-2xl border border-red-900/60 bg-red-950/20 px-4 py-3 text-[15px] font-medium text-red-300">Posiedzenie zostało odwołane.</p>
      )}
      {s.location && <p className="mt-1 flex items-center gap-1.5 text-[15px] text-zinc-400"><MapPin className="h-4 w-4 shrink-0" /> {s.location}</p>}
      {s.stream && (
        <Link href={`/${slug}/transmisja/${id}`}
          className="press mt-4 inline-flex h-11 items-center gap-2 rounded-xl border border-zinc-700 px-4 text-[15px] font-medium text-zinc-200 hover:border-zinc-500">
          <Radio className="h-4 w-4" /> {s.status === 'in_progress' ? 'Oglądaj na żywo' : 'Transmisja'}
        </Link>
      )}

      <h2 className="mb-3 mt-8 text-[13px] font-medium uppercase tracking-wide text-zinc-500">Porządek obrad</h2>
      {s.agenda.length ? (
        <ol className="overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-900/50">
          {s.agenda.map((a, i) => (
            <li key={a.id} className="border-t border-zinc-800/80 px-4 py-3.5 first:border-t-0">
              <p className="text-[15px] font-medium text-zinc-100 [overflow-wrap:anywhere]">{i + 1}. {a.title}</p>
              {s.results.filter((r) => r.item === a.id).map((r) => <ResultRow key={r.id} r={r} slug={slug} />)}
            </li>
          ))}
        </ol>
      ) : <p className="text-[15px] text-zinc-400">Porządek obrad pojawi się przed posiedzeniem.</p>}

      {others.length > 0 && (
        <>
          <h2 className="mb-3 mt-8 text-[13px] font-medium uppercase tracking-wide text-zinc-500">Pozostałe głosowania</h2>
          <div className="space-y-3 rounded-2xl border border-zinc-800 bg-zinc-900/50 px-4 py-3.5">
            {others.map((r) => <div key={r.id}><p className="text-[15px] font-medium text-zinc-100">{voteTitle(r.title)}</p><ResultRow r={r} slug={slug} /></div>)}
          </div>
        </>
      )}

      {s.protocol && (
        <>
          <h2 className="mb-3 mt-8 text-[13px] font-medium uppercase tracking-wide text-zinc-500">Protokół</h2>
          <div className="theme-fixed rounded-2xl bg-white p-6 text-[15px] leading-relaxed text-zinc-900 shadow-sm ring-1 ring-zinc-200 sm:p-10">
            <MarkdownDoc source={s.protocol} />
          </div>
        </>
      )}
    </PublicShell>
  );
}

function ResultRow({ r, slug }: { r: Result; slug: string }) {
  return (
    <div>
      <PublicResult r={r} />
      {r.resolution && (
        <Link href={`/${slug}/rejestr/${r.resolution.id}`} className="press mt-2 inline-flex items-center gap-1.5 text-[14px] text-indigo-300">
          <FileText className="h-4 w-4" /> {r.resolution.signature}
        </Link>
      )}
    </div>
  );
}
