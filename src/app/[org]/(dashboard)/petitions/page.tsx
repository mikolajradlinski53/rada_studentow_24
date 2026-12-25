import Link from 'next/link';
import { EmptyIcon } from '@/components/ui/empty-icon';
import { notFound } from 'next/navigation';
import { ExternalLink, Megaphone } from 'lucide-react';
import { getOrgContext } from '@/lib/org';
import { loadPetitions } from '@/lib/petitions';
import { createServerSupabase } from '@/lib/supabase/server';
import { PetitionCard, type Petition, type Upcoming } from './petition-card';

const GROUPS: { status: Petition['status']; label: string }[] = [
  { status: 'new', label: 'Do przejrzenia' }, { status: 'published', label: 'Opublikowane' },
  { status: 'answered', label: 'Z odpowiedzią' }, { status: 'rejected', label: 'Odrzucone' },
];

/** Petitions for the chair and admins: publish, put on the agenda, answer (migration 061). */
export default async function PetitionsAdminPage({ params }: { params: Promise<{ org: string }> }) {
  const { org } = await params;
  const ctx = await getOrgContext(org);
  if (!ctx || (ctx.role !== 'admin' && ctx.role !== 'chair')) notFound();

  const supabase = await createServerSupabase();
  const [{ data }, { data: sittings }, published] = await Promise.all([
    supabase.from('petitions').select('id, title, body, contact, status, answer, created_at, session:sessions(id, title, status)')
      .eq('org_id', ctx.org.id).order('created_at', { ascending: false }).limit(200),
    supabase.from('sessions').select('id, title').eq('term_id', ctx.termId).eq('kind', 'sitting').is('trial_seats', null)
      .in('status', ['draft', 'scheduled']).order('scheduled_at'),
    loadPetitions(org),
  ]);
  const petitions = (data as unknown as Petition[]) ?? [];
  const supports = new Map(published?.petitions.map((p) => [p.id, p.supports]));

  return (
    <div>
      <div className="mb-6 flex items-end justify-between gap-3">
        <div>
          <h1 className="text-[22px] font-semibold tracking-tight text-zinc-50">Petycje</h1>
          <p className="mt-1 text-sm text-zinc-500">Sprawy od studentów ze strony rady</p>
        </div>
        {published && (
          <Link href={`/${org}/petycje`} target="_blank"
            className="press flex h-10 shrink-0 items-center gap-1.5 rounded-xl border border-zinc-700 px-3.5 text-sm font-medium text-zinc-200 hover:border-zinc-500">
            <ExternalLink className="h-4 w-4" /> Publiczne
          </Link>
        )}
      </div>
      {!petitions.length ? (
        <div className="rounded-2xl border border-dashed border-zinc-800 px-6 py-12 text-center">
          <EmptyIcon icon={Megaphone} />
          <p className="mt-3 text-[15px] text-zinc-300">Nie ma petycji</p>
          <p className="mt-1 text-[13px] text-zinc-500">
            {published ? 'Gdy student coś wyśle, pojawi się tutaj do zatwierdzenia.' : 'Petycje są wyłączone. Administrator włącza je w ustawieniach publicznej strony rady.'}
          </p>
        </div>
      ) : (
        <div className="space-y-8">
          {GROUPS.map((g) => {
            const rows = petitions.filter((p) => p.status === g.status);
            return rows.length > 0 && (
              <section key={g.status} className="space-y-3">
                <h2 className="text-[13px] font-medium uppercase tracking-wide text-zinc-500">{g.label}</h2>
                {rows.map((p) => <PetitionCard key={p.id} org={org} petition={p} supports={supports.get(p.id) ?? null} sittings={(sittings as Upcoming[]) ?? []} />)}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
