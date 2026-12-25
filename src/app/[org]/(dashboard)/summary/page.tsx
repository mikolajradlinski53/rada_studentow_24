import Link from 'next/link';
import { EmptyIcon } from '@/components/ui/empty-icon';
import { notFound } from 'next/navigation';
import { BarChart3, ChevronLeft } from 'lucide-react';
import { getOrgContext } from '@/lib/org';
import { loadTerms } from '@/lib/terms';
import { TermPicker } from '@/components/ui/term-picker';
import { createServerSupabase } from '@/lib/supabase/server';
import type { TermSummary } from '@/lib/summary-card';
import { SummaryCard } from './summary-card';
import { TermArchive } from './term-archive';

/** The term in numbers to share, and in files to keep (migration 066). */
export default async function SummaryPage({
  params, searchParams,
}: { params: Promise<{ org: string }>; searchParams: Promise<{ kadencja?: string }> }) {
  const { org } = await params;
  const ctx = await getOrgContext(org);
  if (!ctx) notFound();

  const supabase = await createServerSupabase();
  const terms = await loadTerms(supabase, ctx.organId);
  const wanted = (await searchParams).kadencja;
  const term = terms.find((t) => t.id === wanted) ?? terms.find((t) => t.id === ctx.termId);
  if (!term) notFound();
  const { data, error } = await supabase.rpc('term_summary', { p_term_id: term.id });
  const summary = data as TermSummary | null;

  return (
    <div>
      <Link href={term.is_active ? `/${org}/stats` : `/${org}/stats?kadencja=${term.id}`}
        className="press -ml-2 mb-3 inline-flex h-9 items-center gap-0.5 rounded-xl pl-1 pr-3 text-[15px] text-indigo-300 hover:bg-zinc-800/40">
        <ChevronLeft className="h-5 w-5" /> Frekwencja
      </Link>
      <h1 className="text-[22px] font-semibold tracking-tight text-zinc-50">Kadencja w liczbach</h1>
      <p className="mt-1 text-sm text-zinc-500">Grafika na Instagram. Same liczby, bez nazwisk.</p>
      <div className="mt-4 empty:hidden"><TermPicker path={`/${org}/summary`} terms={terms} current={term.id} /></div>

      {error || !summary ? (
        <p role="alert" className="mt-6 rounded-2xl border border-dashed border-zinc-800 px-6 py-12 text-center text-[15px] text-zinc-300">Nie udało się policzyć kadencji. Odśwież stronę.</p>
      ) : !summary.sittings && !summary.resolutions ? (
        <div className="mt-6 rounded-2xl border border-dashed border-zinc-800 px-6 py-12 text-center">
          <EmptyIcon icon={BarChart3} />
          <p className="mt-3 text-[15px] text-zinc-300">Jeszcze nie ma czym się pochwalić</p>
          <p className="mt-1 text-[13px] text-zinc-500">Grafika powstanie po pierwszym zakończonym posiedzeniu.</p>
        </div>
      ) : (
        <SummaryCard key={term.id} data={summary} orgName={ctx.org.name} term={term.label} accent={ctx.org.accent_color ?? '#2563eb'} />
      )}

      {(ctx.role === 'admin' || ctx.role === 'chair') && <TermArchive key={`a-${term.id}`} orgName={ctx.org.name} term={{ id: term.id, label: term.label }} />}
    </div>
  );
}
