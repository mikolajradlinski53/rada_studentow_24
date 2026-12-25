import { notFound } from 'next/navigation';
import { getOrgContext } from '@/lib/org';
import { createServerSupabase } from '@/lib/supabase/server';
import { aiEnabled, aiProcessor } from '@/lib/ai-config';
import { loadPeople, loadTasks, plDate } from '@/lib/tasks';
import { NewTaskButton, TaskList } from '@/components/tasks/tasks';
import { ResolutionEditor } from './resolution-editor';

export default async function ResolutionPage({ params }: { params: Promise<{ org: string; id: string }> }) {
  const { org, id } = await params;
  const ctx = await getOrgContext(org);
  if (!ctx) notFound();

  const supabase = await createServerSupabase();
  const { data: r } = await supabase
    .from('resolutions')
    .select('*, session:sessions(title, organ_id, chaired_by), signer:profiles!resolutions_signed_by_fkey(full_name)')
    .eq('id', id)
    .maybeSingle();

  const session = (r as { session?: { organ_id?: string; chaired_by?: string; title?: string } } | null)?.session;
  if (!r || session?.organ_id !== ctx.organId) notFound();

  const { data: { user } } = await supabase.auth.getUser();
  const canEdit =
    ctx.role === 'admin' || ctx.role === 'chair' ||
    (!!session?.chaired_by && session.chaired_by === user?.id);

  // Tasks are written by the term's admin / chair, not by a sitting's stand-in chair (migration 055).
  const canManage = (ctx.role === 'admin' || ctx.role === 'chair');
  const [tasks, people] = await Promise.all([
    loadTasks(supabase, ctx.termId, { resolutionId: r.id }),
    canManage ? loadPeople(supabase, ctx.termId) : [],
  ]);

  return (
    <>
    <ResolutionEditor
      org={org}
      id={r.id}
      signature={r.signature}
      sessionTitle={session?.title ?? ''}
      canEdit={canEdit}
      aiEnabled={aiEnabled()}
      aiProcessor={aiProcessor()}
      signerName={(r as { signer?: { full_name?: string } }).signer?.full_name ?? null}
      signedAt={r.signed_at}
      initial={{
        title: r.title, body: r.body, legal_basis: r.legal_basis ?? '', status: r.status,
        title_en: r.title_en ?? '', body_en: r.body_en ?? '', legal_basis_en: r.legal_basis_en ?? '',
      }}
    />
    {((canManage && r.term_id === ctx.termId) || tasks.length > 0) && (
      <section className="mt-8">
        <div className="mb-2.5 flex items-center justify-between gap-3">
          <h2 className="text-[13px] font-medium uppercase tracking-wide text-zinc-500">Sprawy z tej uchwały</h2>
          {canManage && r.term_id === ctx.termId && <NewTaskButton termId={r.term_id} people={people} resolutionId={r.id} />}
        </div>
        {tasks.length > 0 && (
          <TaskList org={org} tasks={tasks} people={people} canManage={canManage} myMandateId={ctx.mandateId} today={plDate()} showResolution={false} />
        )}
      </section>
    )}
    </>
  );
}
