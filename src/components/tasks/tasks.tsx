'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { clsx } from 'clsx';
import { format, parseISO } from 'date-fns';
import { pl } from 'date-fns/locale';
import { Plus } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { failed } from '@/lib/notify';
import { Sheet } from '@/components/ui/sheet';
import type { Person, Task, TaskStatus } from '@/lib/tasks';

const STATUS: Record<TaskStatus, { label: string; tone: string }> = {
  open: { label: 'Do zrobienia', tone: 'bg-zinc-800 text-zinc-300' },
  in_progress: { label: 'W toku', tone: 'bg-sky-900/40 text-sky-300' },
  done: { label: 'Zrobione', tone: 'bg-emerald-900/50 text-emerald-300' },
};
const field = 'h-12 w-full rounded-xl border border-zinc-700 bg-zinc-800/80 px-4 text-[16px] text-zinc-100 placeholder-zinc-600 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/30';
const label = 'mb-2 block px-1 text-[13px] font-medium text-zinc-400';
const primary = 'press h-12 w-full rounded-xl bg-indigo-600 text-[15px] font-semibold text-white hover:bg-indigo-500 disabled:opacity-40';

type Common = { org: string; people: Person[]; canManage: boolean; myMandateId: string; /** Today in Poland, yyyy-MM-dd. */ today: string };

/** Rows of tasks; a tap opens the status (responsible person) or the whole task (chair). */
export function TaskList({ tasks, showResolution = true, ...c }: Common & { tasks: Task[]; showResolution?: boolean }) {
  const [openId, setOpenId] = useState<string | null>(null);
  const opened = tasks.find((t) => t.id === openId);
  return (
    <>
      <ul className="overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-900/50">
        {tasks.map((t) => {
          const mine = !!c.myMandateId && t.assignee_mandate_id === c.myMandateId;
          const late = t.status !== 'done' && !!t.due_on && t.due_on < c.today;
          const due = t.due_on && (t.due_on === c.today ? 'dziś' : format(parseISO(t.due_on), 'd MMMM', { locale: pl }));
          return (
            <li key={t.id} className="flex items-start gap-3 border-t border-zinc-800/80 px-4 py-3.5 first:border-t-0">
              <div className="min-w-0 flex-1">
                <p className={clsx('text-[15px]', t.status === 'done' ? 'text-zinc-400' : 'text-zinc-100')}>{t.title}</p>
                <p className="mt-0.5 text-[13px] text-zinc-500">
                  {t.assignee?.profile?.full_name ?? 'Bez osoby'}{mine && ' (Ty)'}
                  {due && <> · <span className={clsx(late && 'font-medium text-red-400')}>{late ? `po terminie: ${due}` : `do: ${due}`}</span></>}
                  {showResolution && t.resolution && <> · <Link href={`/${c.org}/resolutions/${t.resolution.id}`} className="text-indigo-300 hover:underline">{t.resolution.signature}</Link></>}
                </p>
                {t.status_note && <p className="mt-1.5 whitespace-pre-line text-[14px] text-zinc-300">{t.status_note}</p>}
              </div>
              <div className="flex shrink-0 flex-col items-end gap-2">
                <span className={clsx('rounded-full px-2.5 py-0.5 text-[12px] font-medium', STATUS[t.status].tone)}>{STATUS[t.status].label}</span>
                {(mine || c.canManage) && (
                  <button onClick={() => setOpenId(t.id)} aria-label={`Zmień: ${t.title}`}
                    className="press flex h-9 items-center rounded-xl border border-zinc-700 px-3 text-[13px] font-medium text-zinc-200 hover:border-zinc-500">
                    Zmień
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {opened && <TaskSheet key={opened.id} task={opened} people={c.people} canManage={c.canManage} onClose={() => setOpenId(null)} />}
    </>
  );
}

export function NewTaskButton({ termId, people, resolutionId }: { termId: string; people: Person[]; resolutionId?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button onClick={() => setOpen(true)}
        className="press flex h-10 shrink-0 items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 text-sm font-semibold text-white hover:bg-indigo-500">
        <Plus className="h-4 w-4" /> Nowa sprawa
      </button>
      {open && <TaskSheet termId={termId} resolutionId={resolutionId} people={people} canManage onClose={() => setOpen(false)} />}
    </>
  );
}

function TaskSheet({ task, termId, resolutionId, people, canManage, onClose }: {
  task?: Task; termId?: string; resolutionId?: string; people: Person[]; canManage: boolean; onClose: () => void;
}) {
  const router = useRouter();
  const [title, setTitle] = useState(task?.title ?? '');
  const [person, setPerson] = useState(task?.assignee_mandate_id ?? '');
  const [due, setDue] = useState(task?.due_on ?? '');
  const [status, setStatus] = useState<TaskStatus>(task?.status ?? 'open');
  const [note, setNote] = useState(task?.status_note ?? '');
  const [busy, setBusy] = useState(false);
  const gone = !!person && !people.some((p) => p.mandateId === person); // left the council since

  const run = async (what: string, write: () => PromiseLike<{ error: { message?: string; code?: string } | null }>) => {
    setBusy(true);
    const { error } = await write();
    setBusy(false);
    if (failed(error, what)) return;
    onClose();
    router.refresh();
  };
  const save = () => run('Nie udało się zapisać sprawy.', () => {
    const db = createClient();
    if (!canManage) return db.rpc('set_task_status', { p_task_id: task!.id, p_status: status, p_note: note });
    const row = { title: title.trim(), assignee_mandate_id: person || null, due_on: due || null };
    return task
      ? db.from('tasks').update({ ...row, status, status_note: note.trim() || null }).eq('id', task.id).select('id').single()
      : db.from('tasks').insert({ ...row, term_id: termId, resolution_id: resolutionId ?? null });
  });
  const remove = () => {
    if (confirm('Usunąć sprawę? Tego nie da się cofnąć.')) {
      void run('Nie udało się usunąć sprawy.', () => createClient().from('tasks').delete().eq('id', task!.id).select('id').single());
    }
  };

  return (
    <Sheet open onClose={onClose} title={task ? (canManage ? 'Sprawa' : task.title) : 'Nowa sprawa'}
      description={task ? undefined : 'Osoba odpowiedzialna dostanie przypomnienie przed terminem.'}>
      <div className="space-y-5">
        {canManage && (
          <>
            <div>
              <label htmlFor="t-title" className={label}>Co jest do zrobienia</label>
              <input id="t-title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} placeholder="np. Wysłać uchwałę do Rektora" className={field} />
            </div>
            <div>
              <label htmlFor="t-person" className={label}>Osoba odpowiedzialna</label>
              <select id="t-person" value={person} onChange={(e) => setPerson(e.target.value)} className={field}>
                <option value="">Bez osoby</option>
                {gone && <option value={person}>{task?.assignee?.profile?.full_name ?? '-'} (poza Radą)</option>}
                {people.map((p) => <option key={p.mandateId} value={p.mandateId}>{p.name}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="t-due" className={label}>Termin <span className="font-normal text-zinc-500">(opcjonalnie)</span></label>
              <input id="t-due" type="date" value={due} onChange={(e) => setDue(e.target.value)} className={field} />
            </div>
          </>
        )}
        {task && (
          <>
            <div role="radiogroup" aria-label="Status sprawy" className="grid grid-cols-3 gap-1 rounded-xl bg-zinc-950/60 p-1 ring-1 ring-zinc-800">
              {(Object.keys(STATUS) as TaskStatus[]).map((s) => (
                <button key={s} type="button" role="radio" aria-checked={status === s} onClick={() => setStatus(s)}
                  className={clsx('h-10 rounded-lg text-[14px] font-medium transition-colors', status === s ? 'bg-zinc-700/80 text-zinc-50 shadow-sm' : 'text-zinc-400 hover:text-zinc-200')}>
                  {STATUS[s].label}
                </button>
              ))}
            </div>
            <div>
              <label htmlFor="t-note" className={label}>Co się dzieje w sprawie <span className="font-normal text-zinc-500">(opcjonalnie)</span></label>
              <textarea id="t-note" rows={3} value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000}
                className="w-full rounded-xl border border-zinc-700 bg-zinc-800/80 px-4 py-3 text-[16px] text-zinc-100 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/30" />
            </div>
          </>
        )}
        <button onClick={save} disabled={busy || (canManage && !title.trim())} className={primary}>
          {busy ? 'Zapisywanie…' : task ? 'Zapisz' : 'Dodaj sprawę'}
        </button>
        {task && canManage && (
          <button onClick={remove} disabled={busy} className="press h-11 w-full rounded-xl text-[14px] font-medium text-red-400 hover:bg-red-950/30 disabled:opacity-40">Usuń sprawę</button>
        )}
      </div>
    </Sheet>
  );
}
