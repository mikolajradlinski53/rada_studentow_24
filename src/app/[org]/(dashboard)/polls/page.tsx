import Link from 'next/link';
import { EmptyIcon } from '@/components/ui/empty-icon';
import { notFound } from 'next/navigation';
import { ChevronLeft, Vote } from 'lucide-react';
import { getOrgContext } from '@/lib/org';
import { createServerSupabase } from '@/lib/supabase/server';
import { PollCard } from '@/components/polls/poll-card';
import { NewDatesButton } from '@/components/polls/new-dates';
import type { Poll } from '@/lib/polls';
import { requiredSeats } from '@/lib/quorum';
import { NewPollButton } from '@/components/polls/new-poll';

/** Open = not closed by hand and before its deadline (evaluated at request time). */
function splitPolls(polls: Poll[]) {
  const now = Date.now();
  const isOpen = (p: Poll) => !p.closed_at && (!p.closes_at || new Date(p.closes_at).getTime() > now);
  return { open: polls.filter(isOpen), closed: polls.filter((p) => !isOpen(p)) };
}

export default async function PollsPage({ params, searchParams }: { params: Promise<{ org: string }>; searchParams: Promise<{ terminy?: string }> }) {
  const { org } = await params;
  const ctx = await getOrgContext(org);
  if (!ctx) notFound();

  const supabase = await createServerSupabase();
  const [{ data }, { data: roster }, { data: organ }, { terminy }] = await Promise.all([
    // Explicit FK: poll_answers links polls and poll_options too, so a bare
    // embed is ambiguous for PostgREST (PGRST201) and returned no polls at all.
    supabase.from('polls').select('*, options:poll_options!poll_options_poll_id_fkey(id, label, position, starts_at)')
      .eq('term_id', ctx.termId).order('created_at', { ascending: false }),
    supabase.from('mandates').select('id, profile:profiles(full_name)')
      .eq('term_id', ctx.termId).eq('is_active', true).eq('role', 'member'),
    supabase.from('organs').select('total_seats, quorum_type, quorum_value').eq('id', ctx.organId).maybeSingle(),
    searchParams,
  ]);
  const members = ((roster as unknown as { id: string; profile: { full_name: string } | null }[] | null) ?? [])
    .map((m) => ({ mandateId: m.id, name: m.profile?.full_name ?? '-' })).sort((a, b) => a.name.localeCompare(b.name, 'pl'));
  const required = requiredSeats(organ?.total_seats ?? members.length, organ);
  const { open, closed } = splitPolls((data as Poll[]) ?? []);
  const polls = [...open, ...closed];
  const canManage = ctx.role === 'admin' || ctx.role === 'chair';

  return (
    <div>
      <Link href={`/${org}/sessions`}
        className="press -ml-2 mb-3 inline-flex h-9 items-center gap-0.5 rounded-xl pl-1 pr-3 text-[15px] text-indigo-300 hover:bg-zinc-800/40">
        <ChevronLeft className="h-5 w-5" /> Posiedzenia
      </Link>
      <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-[22px] font-semibold tracking-tight text-zinc-50">Ankiety</h1>
          <p className="mt-1 text-sm text-zinc-500">Szybkie pytania do składu poza posiedzeniem</p>
        </div>
        {canManage && <div className="flex flex-wrap gap-2"><NewDatesButton termId={ctx.termId} startOpen={terminy === '1'} /><NewPollButton termId={ctx.termId} /></div>}
      </div>

      {!polls.length ? (
        <div className="rounded-2xl border border-dashed border-zinc-800 px-6 py-12 text-center">
          <EmptyIcon icon={Vote} />
          <p className="mt-3 text-[15px] text-zinc-300">Brak ankiet</p>
          <p className="mt-1 text-[13px] text-zinc-500">
            {canManage ? 'Dobierz z radnymi termin posiedzenia albo zapytaj ich o zdanie.' : 'Gdy przewodniczący zada pytanie, pojawi się tutaj.'}
          </p>
        </div>
      ) : (
        <div className="space-y-8">
          {open.length > 0 && (
            <section className="space-y-3">
              <h2 className="text-[13px] font-medium uppercase tracking-wide text-zinc-500">Trwają</h2>
              {open.map((p) => <PollCard key={p.id} org={org} poll={p} myMandateId={ctx.mandateId} canManage={canManage} members={members} required={required} />)}
            </section>
          )}
          {closed.length > 0 && (
            <section className="space-y-3">
              <h2 className="text-[13px] font-medium uppercase tracking-wide text-zinc-500">Zakończone</h2>
              {closed.map((p) => <PollCard key={p.id} org={org} poll={p} myMandateId={ctx.mandateId} canManage={canManage} members={members} required={required} />)}
            </section>
          )}
        </div>
      )}
    </div>
  );
}
