import { notFound } from 'next/navigation';
import { EmptyIcon } from '@/components/ui/empty-icon';
import { FilePen } from 'lucide-react';
import { getOrgContext } from '@/lib/org';
import { isVotingRole } from '@/lib/roles';
import { createServerSupabase } from '@/lib/supabase/server';
import { NewProposal, ProposalCard, type Proposal, type Upcoming } from './proposal-card';

const GROUPS: { status: Proposal['status'][]; label: string }[] = [
  { status: ['submitted'], label: 'U prezydium' }, { status: ['open'], label: 'Zbierają poparcie' },
  { status: ['draft'], label: 'Twoje szkice' }, { status: ['on_agenda'], label: 'W porządku obrad' },
  { status: ['declined', 'withdrawn'], label: 'Zakończone' },
];

/** Draft resolutions written by the council itself (migration 066). */
export default async function ProposalsPage({ params }: { params: Promise<{ org: string }> }) {
  const { org } = await params;
  const ctx = await getOrgContext(org);
  if (!ctx) notFound();

  const supabase = await createServerSupabase();
  const canManage = ctx.role === 'admin' || ctx.role === 'chair';
  const [{ data, error }, { data: sittings }] = await Promise.all([
    supabase.from('proposals')
      .select('id, mandate_id, title, body, reason, status, answer, created_at, author:mandates!proposals_mandate_id_fkey(profile:profiles(full_name)), supports:proposal_supports(mandate_id, mandate:mandates(profile:profiles(full_name))), item:agenda_items(session:sessions(id, title, status))')
      .eq('term_id', ctx.termId).order('updated_at', { ascending: false }).limit(300),
    canManage
      ? supabase.from('sessions').select('id, title').eq('term_id', ctx.termId).eq('kind', 'sitting').is('trial_seats', null)
        .in('status', ['draft', 'scheduled']).order('scheduled_at')
      : Promise.resolve({ data: [] }),
  ]);
  const proposals = (data as unknown as Proposal[] | null) ?? [];

  return (
    <div>
      <div className="mb-6 flex items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-[22px] font-semibold tracking-tight text-zinc-50">Projekty uchwał</h1>
          <p className="mt-1 text-sm text-zinc-500">Napisz projekt, zbierz poparcie, wyślij do prezydium</p>
        </div>
        {ctx.mandateId && <NewProposal org={org} />}
      </div>
      {error ? (
        <p role="alert" className="rounded-2xl border border-dashed border-zinc-800 px-6 py-12 text-center text-[15px] text-zinc-300">Nie udało się wczytać projektów. Odśwież stronę.</p>
      ) : !proposals.length ? (
        <div className="rounded-2xl border border-dashed border-zinc-800 px-6 py-12 text-center">
          <EmptyIcon icon={FilePen} />
          <p className="mt-3 text-[15px] text-zinc-300">Nie ma jeszcze projektów</p>
          <p className="mt-1 text-[13px] text-zinc-500">Każdy w radzie może napisać uchwałę. Szkic widzisz tylko Ty, dopóki go nie pokażesz.</p>
        </div>
      ) : (
        <div className="space-y-8">
          {GROUPS.map((g) => {
            const rows = proposals.filter((p) => g.status.includes(p.status));
            return rows.length > 0 && (
              <section key={g.label}>
                <h2 className="mb-3 text-[13px] font-medium uppercase tracking-wide text-zinc-500">{g.label}</h2>
                <div className="rise-list space-y-3">
                  {rows.map((p) => (
                    <ProposalCard key={p.id} org={org} proposal={p} myMandateId={ctx.mandateId} canManage={canManage}
                      canSupport={isVotingRole(ctx.role)} sittings={(sittings as Upcoming[] | null) ?? []} />
                  ))}
                </div>
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
