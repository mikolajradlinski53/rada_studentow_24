import { notFound } from 'next/navigation';
import Link from 'next/link';
import { clsx } from 'clsx';
import { CalendarDays, ChevronRight, FileText } from 'lucide-react';
import { createServerSupabase } from '@/lib/supabase/server';
import { PublicShell } from '@/components/ui/public-shell';
import { plDay, plLong, plMonthShort } from '@/lib/dates';
import { loadPetitions, supportLabel } from '@/lib/petitions';
import { ROLE_LABEL } from '@/lib/roles';
import type { Role, SessionStatus } from '@/types/database';

/** public_portal() (migration 059): null sections are switched off. */
type Sitting = { id: string; title: string; at: string; status: SessionStatus; upcoming: boolean; location: string | null; stream: boolean };
type Portal = { name: string; sittings: Sitting[] | null; members: { name: string; role: Role }[] | null };

const heading = 'mb-3 text-[13px] font-medium uppercase tracking-wide text-zinc-500';
const list = 'overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-900/50';
const ROLES: Role[] = ['chair', 'member', 'secretary', 'auditor'];
const GROUP: Partial<Record<Role, string>> = { chair: ROLE_LABEL.chair, member: 'Radni', secretary: 'Protokolanci', auditor: ROLE_LABEL.auditor };

export async function generateMetadata({ params }: { params: Promise<{ org: string }> }) {
  const supabase = await createServerSupabase();
  const { data } = await supabase.rpc('public_portal', { p_slug: (await params).org });
  return { title: (data as Portal | null)?.name ?? 'RadaStudentów24' };
}

/** The council's page for every student: no sign-in. */
export default async function PortalPage({ params }: { params: Promise<{ org: string }> }) {
  const { org: slug } = await params;
  const supabase = await createServerSupabase();
  const [{ data }, { data: resolutions }, petitions] = await Promise.all([
    supabase.rpc('public_portal', { p_slug: slug }),
    supabase.from('resolutions').select('id, signature, title, organizations!inner(slug)')
      .eq('organizations.slug', slug).eq('status', 'published').order('signed_at', { ascending: false, nullsFirst: false }).limit(3),
    loadPetitions(slug),
  ]);
  const portal = data as Portal | null;
  if (!portal) notFound();

  const upcoming = (portal.sittings ?? []).filter((s) => s.upcoming).reverse();
  const past = (portal.sittings ?? []).filter((s) => !s.upcoming);

  return (
    <PublicShell orgName={portal.name} slug={slug} home="portal">
      <h1 className="text-[26px] font-semibold tracking-tight text-zinc-50">{portal.name}</h1>
      <p className="mt-1 text-[15px] text-zinc-500">Co uchwala rada i kiedy się spotyka.</p>

      <div className="mt-8 space-y-10">
        {portal.sittings && (
          <section>
            <h2 className={heading}>Najbliższe posiedzenia</h2>
            {upcoming.length ? <Sittings slug={slug} rows={upcoming} /> : <p className="text-[15px] text-zinc-400">Nie ma jeszcze zaplanowanego posiedzenia.</p>}
          </section>
        )}

        <section>
          <div className="flex items-baseline justify-between gap-3">
            <h2 className={heading}>Ostatnie uchwały</h2>
            <Link href={`/${slug}/rejestr`} className="press text-[14px] text-indigo-300">Wszystkie</Link>
          </div>
          {resolutions?.length ? (
            <div className={list}>
              {resolutions.map((r, i) => (
                <Link key={r.id} href={`/${slug}/rejestr/${r.id}`}
                  className={clsx('press flex items-center gap-3 px-4 py-3.5 hover:bg-zinc-800/30', i > 0 && 'border-t border-zinc-800/80')}>
                  <FileText className="h-[18px] w-[18px] shrink-0 text-indigo-300" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[15px] font-medium text-zinc-100">{r.signature}</div>
                    <div className="line-clamp-2 text-[13px] leading-snug text-zinc-500">{r.title}</div>
                  </div>
                  <ChevronRight className="h-4 w-4 shrink-0 text-zinc-600" aria-hidden />
                </Link>
              ))}
            </div>
          ) : <p className="text-[15px] text-zinc-400">Nie ma jeszcze opublikowanych uchwał.</p>}
        </section>

        {petitions && (
          <section>
            <div className="flex items-baseline justify-between gap-3">
              <h2 className={heading}>Petycje</h2>
              <Link href={`/${slug}/petycje`} className="press text-[14px] text-indigo-300">Wszystkie</Link>
            </div>
            {petitions.petitions.length > 0 && (
              <div className={clsx(list, 'mb-3')}>
                {petitions.petitions.slice(0, 3).map((p, i) => (
                  <Link key={p.id} href={`/${slug}/petycje/${p.id}`}
                    className={clsx('press block px-4 py-3.5 hover:bg-zinc-800/30', i > 0 && 'border-t border-zinc-800/80')}>
                    <div className="text-[15px] font-medium text-zinc-100 [overflow-wrap:anywhere]">{p.title}</div>
                    <div className="mt-0.5 text-[13px] tabular-nums text-zinc-500">{supportLabel(p.supports)}</div>
                  </Link>
                ))}
              </div>
            )}
            <Link href={`/${slug}/petycje/nowa`}
              className="press inline-flex h-11 items-center rounded-xl border border-zinc-700 px-4 text-[15px] font-medium text-zinc-200 hover:border-zinc-500">Napisz petycję</Link>
          </section>
        )}

        {past.length > 0 && (
          <section>
            <h2 className={heading}>Poprzednie posiedzenia</h2>
            <Sittings slug={slug} rows={past} />
          </section>
        )}

        {portal.members && portal.members.length > 0 && (
          <section>
            <h2 className={heading}>Skład rady</h2>
            <div className={clsx(list, 'space-y-5 p-4 sm:p-5')}>
              {ROLES.map((role) => {
                const people = portal.members!.filter((m) => m.role === role);
                return people.length > 0 && (
                  <div key={role}>
                    <h3 className="text-[13px] text-zinc-500">{GROUP[role]}</h3>
                    <ul className="mt-1.5 grid gap-x-6 gap-y-1 text-[15px] text-zinc-200 sm:grid-cols-2">
                      {people.map((m, i) => <li key={i}>{m.name}</li>)}
                    </ul>
                  </div>
                );
              })}
            </div>
          </section>
        )}
      </div>
    </PublicShell>
  );
}

function Sittings({ slug, rows }: { slug: string; rows: Sitting[] }) {
  return (
    <div className={list}>
      {rows.map((s, i) => {
        const at = new Date(s.at);
        return (
          <Link key={s.id} href={`/${slug}/portal/${s.id}`}
            className={clsx('press flex items-center gap-3.5 px-4 py-3.5 hover:bg-zinc-800/30', i > 0 && 'border-t border-zinc-800/80')}>
            <span className="flex h-11 w-11 shrink-0 flex-col items-center justify-center rounded-xl bg-zinc-800 leading-none">
              <span className="text-[16px] font-semibold tabular-nums text-zinc-100">{plDay(at)}</span>
              <span className="mt-0.5 text-[11px] text-zinc-400">{plMonthShort(at)}</span>
            </span>
            <div className="min-w-0 flex-1">
              <div className={clsx('text-[15px] font-medium [overflow-wrap:anywhere]', s.status === 'cancelled' ? 'text-zinc-400 line-through' : 'text-zinc-100')}>{s.title}</div>
              <div className="mt-0.5 flex items-center gap-1.5 text-[13px] text-zinc-500">
                <CalendarDays className="h-3.5 w-3.5 shrink-0" />
                {s.status === 'in_progress' ? <span className="font-medium text-emerald-300">Trwa teraz</span> : plLong(at)}
                {s.status === 'cancelled' && <span className="font-medium text-red-300">Odwołane</span>}
              </div>
            </div>
            <ChevronRight className="h-4 w-4 shrink-0 text-zinc-600" aria-hidden />
          </Link>
        );
      })}
    </div>
  );
}
