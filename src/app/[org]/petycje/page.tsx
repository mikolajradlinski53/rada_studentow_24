import { notFound } from 'next/navigation';
import { EmptyIcon } from '@/components/ui/empty-icon';
import Link from 'next/link';
import { clsx } from 'clsx';
import { ChevronLeft, ChevronRight, Megaphone, Plus } from 'lucide-react';
import { PublicShell } from '@/components/ui/public-shell';
import { loadPetitions, supportLabel } from '@/lib/petitions';

/** Petitions the council has published. No sign-in. */
export default async function PetitionsPage({ params }: { params: Promise<{ org: string }> }) {
  const { org: slug } = await params;
  const data = await loadPetitions(slug);
  if (!data) notFound();

  return (
    <PublicShell orgName={data.name} slug={slug} home="portal">
      <Link href={`/${slug}/portal`}
        className="press -ml-2 mb-3 inline-flex h-9 items-center gap-0.5 rounded-xl pl-1 pr-3 text-[15px] text-indigo-300 hover:bg-zinc-800/40">
        <ChevronLeft className="h-5 w-5" /> Strona rady
      </Link>
      <h1 className="text-[26px] font-semibold tracking-tight text-zinc-50">Petycje studentów</h1>
      <p className="mt-1 text-[15px] text-zinc-500">Napisz, czym rada ma się zająć, albo poprzyj czyjś pomysł.</p>
      <Link href={`/${slug}/petycje/nowa`}
        className="press mt-5 inline-flex h-12 items-center gap-2 rounded-xl bg-indigo-600 px-5 text-[15px] font-semibold text-white hover:bg-indigo-500">
        <Plus className="h-4 w-4" /> Napisz petycję
      </Link>

      {data.petitions.length ? (
        <div className="mt-6 overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-900/50">
          {data.petitions.map((p, i) => (
            <Link key={p.id} href={`/${slug}/petycje/${p.id}`}
              className={clsx('press flex items-center gap-3 px-4 py-3.5 hover:bg-zinc-800/30', i > 0 && 'border-t border-zinc-800/80')}>
              <div className="min-w-0 flex-1">
                <div className="text-[15px] font-medium text-zinc-100 [overflow-wrap:anywhere]">{p.title}</div>
                <div className="mt-0.5 text-[13px] tabular-nums text-zinc-500">
                  {supportLabel(p.supports)}{p.status === 'answered' && <span className="ml-2 text-emerald-300">Rada odpowiedziała</span>}
                </div>
              </div>
              <ChevronRight className="h-4 w-4 shrink-0 text-zinc-600" aria-hidden />
            </Link>
          ))}
        </div>
      ) : (
        <div className="mt-6 rounded-2xl border border-dashed border-zinc-800 px-6 py-12 text-center">
          <EmptyIcon icon={Megaphone} />
          <p className="mt-3 text-[15px] text-zinc-300">Nie ma jeszcze żadnej petycji</p>
        </div>
      )}
    </PublicShell>
  );
}
