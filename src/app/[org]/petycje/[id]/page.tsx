import { notFound } from 'next/navigation';
import Link from 'next/link';
import { CalendarDays, ChevronLeft } from 'lucide-react';
import { PublicShell } from '@/components/ui/public-shell';
import { plLong } from '@/lib/dates';
import { UUID, loadPetitions, supportLabel } from '@/lib/petitions';
import { SupportButton } from './support-button';

export default async function PetitionPage({ params }: { params: Promise<{ org: string; id: string }> }) {
  const { org: slug, id } = await params;
  if (!UUID.test(id)) notFound();
  const data = await loadPetitions(slug, id);
  const p = data?.petitions[0];
  if (!data || !p) notFound();

  return (
    <PublicShell orgName={data.name} slug={slug} home="portal">
      <Link href={`/${slug}/petycje`}
        className="press -ml-2 mb-3 inline-flex h-9 items-center gap-0.5 rounded-xl pl-1 pr-3 text-[15px] text-indigo-300 hover:bg-zinc-800/40">
        <ChevronLeft className="h-5 w-5" /> Petycje
      </Link>
      <h1 className="text-[24px] font-semibold leading-tight tracking-tight text-zinc-50 [overflow-wrap:anywhere]">{p.title}</h1>
      <p className="mt-1 text-[13px] text-zinc-500">Opublikowana {plLong(new Date(p.published_at)).split(' · ')[0]}</p>
      <p className="mt-5 whitespace-pre-wrap text-[16px] leading-relaxed text-zinc-200 [overflow-wrap:anywhere]">{p.body}</p>

      {p.sitting && (
        <Link href={`/${slug}/portal/${p.sitting.id}`}
          className="press mt-6 flex items-center gap-3 rounded-2xl border border-zinc-800 bg-zinc-900/50 px-4 py-3.5 hover:bg-zinc-800/30">
          <CalendarDays className="h-5 w-5 shrink-0 text-indigo-300" />
          <span className="min-w-0 text-[15px] text-zinc-200">Na posiedzeniu: {p.sitting.title}, {plLong(new Date(p.sitting.at)).split(' · ')[0]}</span>
        </Link>
      )}

      {p.answer && (
        <section className="mt-6 rounded-2xl border border-emerald-800/60 bg-emerald-950/20 p-4 sm:p-5">
          <h2 className="text-[13px] font-semibold text-emerald-300">Odpowiedź rady</h2>
          <p className="mt-2 whitespace-pre-wrap text-[15px] leading-relaxed text-zinc-200 [overflow-wrap:anywhere]">{p.answer}</p>
        </section>
      )}

      <div className="mt-8 border-t border-zinc-800/80 pt-6">
        <p className="text-[17px] font-semibold tabular-nums text-zinc-100">{supportLabel(p.supports)}</p>
        {p.status === 'published' && <SupportButton slug={slug} id={p.id} supported={p.supported} />}
        <p className="mt-3 text-[13px] leading-relaxed text-zinc-500">Poparcie jest anonimowe i orientacyjne: liczymy jedno na przeglądarkę, bez sprawdzania, kto klika.</p>
      </div>
    </PublicShell>
  );
}
