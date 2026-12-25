import { clsx } from 'clsx';
import type { OrgContext } from '@/lib/org';
import { plDay, plMonthShort } from '@/lib/dates';
import { plural } from '@/lib/plural';
import { isVotingRole } from '@/lib/roles';
import { createServerSupabase } from '@/lib/supabase/server';

type Stats = { mandate_id: string; sittings_total: number; sittings_present: number; votes_total: number; votes_cast: number };

/** A councillor's own numbers this term. Nothing here can be shared or seen by others. */
export async function MyTerm({ ctx }: { ctx: OrgContext }) {
  if (!ctx.mandateId || !isVotingRole(ctx.role)) return null;
  const supabase = await createServerSupabase();
  const [{ data: stats }, { data: held }, { data: mine }, { count: proposals }, { data: amendments }, { count: speeches }] = await Promise.all([
    supabase.rpc('term_member_stats', { p_term_id: ctx.termId }),
    supabase.from('sessions').select('id, title, scheduled_at').eq('term_id', ctx.termId).eq('kind', 'sitting').is('trial_seats', null)
      .not('opened_at', 'is', null).in('status', ['in_progress', 'closed', 'protocol_pending', 'archived']).order('scheduled_at'),
    supabase.from('attendance').select('session_id').eq('mandate_id', ctx.mandateId).in('status', ['present', 'late', 'left_early']),
    supabase.from('proposals').select('id', { count: 'exact', head: true }).eq('mandate_id', ctx.mandateId).neq('status', 'draft'),
    supabase.from('amendments').select('status').eq('mandate_id', ctx.mandateId).neq('status', 'withdrawn'),
    supabase.from('floor_requests').select('id, session:sessions!inner(trial_seats)', { count: 'exact', head: true })
      .eq('mandate_id', ctx.mandateId).neq('kind', 'formal').not('called_at', 'is', null).is('session.trial_seats', null),
  ]);
  const me = ((stats as Stats[] | null) ?? []).find((r) => r.mandate_id === ctx.mandateId);
  if (!me) return null;
  const was = new Set((mine ?? []).map((a) => a.session_id));
  const adopted = (amendments ?? []).filter((a) => a.status === 'accepted').length;
  const n = { proposals: proposals ?? 0, amendments: amendments?.length ?? 0, speeches: speeches ?? 0 };

  return (
    <section aria-labelledby="my-term" className="space-y-3">
      <h2 id="my-term" className="text-sm font-medium text-zinc-400">Moja kadencja</h2>
      <div className="rounded-2xl border border-zinc-800 bg-zinc-900/50 p-4">
        {me.sittings_total || me.votes_total ? (
          <>
            <div className="grid grid-cols-2 gap-3">
              <Ring label="Obecność" part={me.sittings_present} total={me.sittings_total} />
              <Ring label="Głosowania" part={me.votes_cast} total={me.votes_total} />
            </div>
            {!!held?.length && (
              <ol className="mt-4 flex flex-wrap justify-center gap-1.5" aria-label="Posiedzenia po kolei">
                {held.map((s) => {
                  const d = new Date(s.scheduled_at), here = was.has(s.id);
                  const text = `${plDay(d)} ${plMonthShort(d)}, ${s.title}: ${here ? 'obecność' : 'nieobecność'}`;
                  return <li key={s.id} title={text} aria-label={text} className={clsx('h-3 w-3 rounded-full', here ? 'bg-emerald-500' : 'border border-zinc-600')} />;
                })}
              </ol>
            )}
          </>
        ) : <p className="text-[14px] text-zinc-400">Liczby pojawią się po pierwszym posiedzeniu.</p>}
        <dl className="mt-4 grid grid-cols-3 gap-2 border-t border-zinc-800/80 pt-4 text-center">
          <Count n={n.speeches} label={plural(n.speeches, 'zabranie głosu', 'zabrania głosu', 'zabrań głosu')} />
          <Count n={n.proposals} label={plural(n.proposals, 'projekt', 'projekty', 'projektów')} />
          <Count n={n.amendments} label={`${plural(n.amendments, 'poprawka', 'poprawki', 'poprawek')}${adopted ? `, ${adopted} ${plural(adopted, 'przyjęta', 'przyjęte', 'przyjętych')}` : ''}`} />
        </dl>
      </div>
      <p className="px-1 text-[12px] leading-relaxed text-zinc-500">To zestawienie widzisz tylko Ty. Sama frekwencja jest też w zakładce Frekwencja, dla całej rady.</p>
    </section>
  );
}

function Ring({ label, part, total }: { label: string; part: number; total: number }) {
  const share = total ? part / total : 0;
  const len = 2 * Math.PI * 42;
  return (
    <div className="text-center">
      <div className="relative mx-auto h-28 w-28">
        <svg viewBox="0 0 100 100" className="h-full w-full -rotate-90" aria-hidden>
          <circle cx="50" cy="50" r="42" fill="none" strokeWidth="9" className="stroke-zinc-800" />
          {share > 0 && <circle cx="50" cy="50" r="42" fill="none" strokeWidth="9" strokeLinecap="round" className="ring-in stroke-indigo-500" strokeDasharray={`${len * share} ${len}`} />}
        </svg>
        <span className="absolute inset-0 flex items-center justify-center text-[22px] font-semibold tabular-nums text-zinc-50">{total ? `${Math.round(share * 100)}%` : '-'}</span>
      </div>
      <div className="mt-1.5 text-[14px] font-medium text-zinc-200">{label}</div>
      <div className="text-[12px] tabular-nums text-zinc-500">{part} z {total}</div>
    </div>
  );
}

function Count({ n, label }: { n: number; label: string }) {
  return (
    <div className="flex flex-col-reverse justify-end">
      <dt className="text-[12px] leading-snug text-zinc-500">{label}</dt>
      <dd className="text-[20px] font-semibold tabular-nums text-zinc-50">{n}</dd>
    </div>
  );
}
