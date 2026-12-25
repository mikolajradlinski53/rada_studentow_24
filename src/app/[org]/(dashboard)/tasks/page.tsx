import { notFound } from 'next/navigation';
import { EmptyIcon } from '@/components/ui/empty-icon';
import { ListChecks } from 'lucide-react';
import { getOrgContext } from '@/lib/org';
import { createServerSupabase } from '@/lib/supabase/server';
import { loadPeople, loadTasks, plDate } from '@/lib/tasks';
import { NewTaskButton, TaskList } from '@/components/tasks/tasks';

export default async function TasksPage({ params }: { params: Promise<{ org: string }> }) {
  const { org } = await params;
  const ctx = await getOrgContext(org);
  if (!ctx) notFound();

  const supabase = await createServerSupabase();
  const [tasks, people] = await Promise.all([loadTasks(supabase, ctx.termId), loadPeople(supabase, ctx.termId)]);
  const canManage = ctx.role === 'admin' || ctx.role === 'chair';
  const mine = tasks.filter((t) => t.status !== 'done' && !!ctx.mandateId && t.assignee_mandate_id === ctx.mandateId);
  const open = tasks.filter((t) => t.status !== 'done' && !mine.includes(t));
  const done = tasks.filter((t) => t.status === 'done').sort((a, b) => (b.done_at ?? '').localeCompare(a.done_at ?? ''));
  const common = { org, people, canManage, myMandateId: ctx.mandateId, today: plDate() };

  return (
    <div>
      <div className="mb-6 flex items-end justify-between gap-3">
        <div>
          <h1 className="text-[22px] font-semibold tracking-tight text-zinc-50">Sprawy</h1>
          <p className="mt-1 text-sm text-zinc-500">Kto, co i do kiedy po posiedzeniach</p>
        </div>
        {canManage && <NewTaskButton termId={ctx.termId} people={people} />}
      </div>
      {!tasks.length ? (
        <div className="rounded-2xl border border-dashed border-zinc-800 px-6 py-12 text-center">
          <EmptyIcon icon={ListChecks} />
          <p className="mt-3 text-[15px] text-zinc-300">Brak spraw</p>
          <p className="mt-1 text-[13px] text-zinc-500">
            {canManage ? 'Dodaj sprawę tutaj albo na stronie uchwały, z której wynika.' : 'Gdy przewodniczący doda sprawę, pojawi się tutaj.'}
          </p>
        </div>
      ) : (
        <div className="space-y-8">
          {([['Twoje', mine], [mine.length ? 'Pozostałe' : 'Otwarte', open], ['Zrobione', done]] as const).map(([name, list]) => list.length > 0 && (
            <section key={name}>
              <h2 className="mb-2.5 text-[13px] font-medium uppercase tracking-wide text-zinc-500">{name}</h2>
              <TaskList tasks={list} {...common} />
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
