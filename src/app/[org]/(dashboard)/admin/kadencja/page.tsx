import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ChevronLeft } from 'lucide-react';
import { getOrgContext } from '@/lib/org';
import { createServerSupabase } from '@/lib/supabase/server';
import type { Role } from '@/types/database';
import { NewTermForm, type TermPerson } from './new-term-form';

/** Ends the running term and starts the next one (migration 065). */
export default async function NewTermPage({ params }: { params: Promise<{ org: string }> }) {
  const { org } = await params;
  const ctx = await getOrgContext(org);
  if (!ctx || ctx.role !== 'admin') notFound();

  const supabase = await createServerSupabase();
  const count = { count: 'exact', head: true } as const;
  const [term, organ, members, live, coming, tasks, polls, pending, proposals] = await Promise.all([
    supabase.from('terms').select('label, starts_at, ends_at').eq('id', ctx.termId).single(),
    supabase.from('organs').select('total_seats').eq('id', ctx.organId).single(),
    supabase.from('mandates').select('id, role, profile:profiles(full_name, email)').eq('term_id', ctx.termId).eq('is_active', true),
    supabase.from('sessions').select('title').eq('term_id', ctx.termId).eq('status', 'in_progress'),
    supabase.from('sessions').select('id', count).eq('term_id', ctx.termId).in('status', ['draft', 'scheduled']),
    supabase.from('tasks').select('id', count).eq('term_id', ctx.termId).neq('status', 'done'),
    supabase.from('polls').select('id', count).eq('term_id', ctx.termId).is('closed_at', null),
    supabase.from('invitations').select('id', count).eq('term_id', ctx.termId).is('accepted_at', null),
    supabase.from('proposals').select('id', count).eq('term_id', ctx.termId).in('status', ['open', 'submitted']),
  ]);
  // The admin decides on these numbers: a failed query must not read as zero.
  const broken = [term, organ, members, live, coming, tasks, polls, pending, proposals].some((r) => r.error);

  const people = ((members.data ?? []) as unknown as { id: string; role: Role; profile: { full_name: string | null; email: string } | null }[])
    .map((m): TermPerson => ({ id: m.id, role: m.role, name: m.profile?.full_name || m.profile?.email || '-' }))
    .sort((a, b) => a.name.localeCompare(b.name, 'pl'));

  return (
    <div>
      <Link href={`/${org}/admin?tab=organizacja`}
        className="press -ml-2 mb-3 inline-flex h-9 items-center gap-0.5 rounded-xl pl-1 pr-3 text-[15px] text-indigo-300 hover:bg-zinc-800/40">
        <ChevronLeft className="h-5 w-5" /> Organizacja
      </Link>
      <h1 className="text-[22px] font-semibold tracking-tight text-zinc-50">Nowa kadencja</h1>
      {broken || !term.data || !organ.data ? (
        <p role="alert" className="mt-6 rounded-2xl border border-dashed border-zinc-800 px-6 py-12 text-center text-[15px] text-zinc-300">
          Nie udało się wczytać danych kadencji. Odśwież stronę.
        </p>
      ) : (
        <NewTermForm slug={org} termId={ctx.termId} myMandateId={ctx.mandateId} current={term.data} seats={organ.data.total_seats} people={people}
          live={(live.data ?? []).map((s) => s.title as string)}
          counts={{ coming: coming.count ?? 0, tasks: tasks.count ?? 0, polls: polls.count ?? 0, pending: pending.count ?? 0, proposals: proposals.count ?? 0 }} />
      )}
    </div>
  );
}
