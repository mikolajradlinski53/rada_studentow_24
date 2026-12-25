import Link from 'next/link';
import { EmptyIcon } from '@/components/ui/empty-icon';
import { notFound } from 'next/navigation';
import { ChevronRight, ClipboardCheck } from 'lucide-react';
import { getOrgContext } from '@/lib/org';
import { createServerSupabase } from '@/lib/supabase/server';
import { plLong } from '@/lib/dates';
import { AgendaEditor } from '@/components/session/agenda-editor';
import type { AgendaItem } from '@/types/database';

export const metadata = { title: 'Akceptacja porządku obrad · RadaStudentów24' };

type Row = AgendaItem & { session: { id: string; title: string; scheduled_at: string; status: string } };

/**
 * Komisja Rewizyjna: every agenda item waiting for its approval (migration 048),
 * grouped by sitting - with the draft resolution, the question put to the vote
 * and the materials, so the KR decides on the full content.
 */
export default async function ReviewPage({ params }: { params: Promise<{ org: string }> }) {
  const { org } = await params;
  const ctx = await getOrgContext(org);
  if (!ctx || !['auditor', 'admin', 'chair'].includes(ctx.role)) notFound();
  const isKr = ctx.role === 'auditor';

  const supabase = await createServerSupabase();
  const { data } = await supabase
    .from('agenda_items')
    .select('*, attachments:agenda_attachments(*), session:sessions!inner(id, title, scheduled_at, status, term_id)')
    .in('approval_status', ['pending', 'rejected'])
    .eq('session.term_id', ctx.termId)
    .in('session.status', ['draft', 'scheduled', 'in_progress'])
    .order('position');
  const rows = (data as unknown as Row[]) ?? [];

  const bySession = new Map<string, { session: Row['session']; items: AgendaItem[] }>();
  for (const r of rows) {
    const g = bySession.get(r.session.id) ?? { session: r.session, items: [] };
    g.items.push(r);
    bySession.set(r.session.id, g);
  }
  const groups = [...bySession.values()].sort((a, b) => a.session.scheduled_at.localeCompare(b.session.scheduled_at));
  const pending = rows.filter((r) => r.approval_status === 'pending').length;

  return (
    <div>
      <h1 className="text-[22px] font-semibold tracking-tight text-zinc-50">Akceptacja porządku obrad</h1>
      <p className="mt-1 text-[14px] text-zinc-500">
        {isKr
          ? 'Nowe i zmienione punkty trafiają do radnych dopiero po akceptacji Komisji Rewizyjnej.'
          : 'Punkty czekające na Komisję Rewizyjną i odrzucone do poprawy.'}
      </p>

      {!groups.length ? (
        <div className="mt-6 rounded-2xl border border-dashed border-zinc-800 px-6 py-12 text-center">
          <EmptyIcon icon={ClipboardCheck} />
          <p className="mt-3 text-[15px] text-zinc-300">Nic nie czeka na akceptację</p>
          <p className="mt-1 text-[13px] text-zinc-500">Gdy prowadzący doda lub zmieni punkt porządku obrad, pojawi się tutaj.</p>
        </div>
      ) : (
        <div className="mt-6 space-y-8">
          {pending > 0 && (
            <p className="text-[13px] font-medium text-amber-300">Do decyzji: {pending}</p>
          )}
          {groups.map((g) => (
            <section key={g.session.id}>
              <Link href={`/${org}/sessions/${g.session.id}`}
                className="press mb-2.5 flex items-center justify-between gap-3 rounded-xl px-1 py-1 hover:bg-zinc-800/30">
                <div className="min-w-0">
                  <div className="truncate text-[16px] font-medium text-zinc-100">{g.session.title}</div>
                  <div className="text-[13px] text-zinc-500">{plLong(new Date(g.session.scheduled_at))}</div>
                </div>
                <ChevronRight className="h-4 w-4 shrink-0 text-zinc-500" />
              </Link>
              <AgendaEditor sessionId={g.session.id} initialItems={g.items} canEdit={false} canManageMaterials={false}
                canEditVoting={false} orgId={ctx.org.id} myMandateId={ctx.mandateId} canReview={isKr} numberFromPosition />
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
