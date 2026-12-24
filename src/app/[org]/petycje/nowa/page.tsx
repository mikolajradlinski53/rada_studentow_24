import { notFound } from 'next/navigation';
import Link from 'next/link';
import { ChevronLeft } from 'lucide-react';
import { PublicShell } from '@/components/ui/public-shell';
import { loadPetitions } from '@/lib/petitions';
import { PetitionForm } from './petition-form';

export default async function NewPetitionPage({ params }: { params: Promise<{ org: string }> }) {
  const { org: slug } = await params;
  const data = await loadPetitions(slug);
  if (!data) notFound();
  return (
    <PublicShell orgName={data.name} slug={slug} home="portal">
      <Link href={`/${slug}/petycje`}
        className="press -ml-2 mb-3 inline-flex h-9 items-center gap-0.5 rounded-xl pl-1 pr-3 text-[15px] text-indigo-300 hover:bg-zinc-800/40">
        <ChevronLeft className="h-5 w-5" /> Petycje
      </Link>
      <h1 className="text-[26px] font-semibold tracking-tight text-zinc-50">Napisz petycję</h1>
      <p className="mt-1 text-[15px] text-zinc-500">Rada przejrzy ją przed publikacją. Nie podawaj danych innych osób.</p>
      <PetitionForm slug={slug} />
    </PublicShell>
  );
}
