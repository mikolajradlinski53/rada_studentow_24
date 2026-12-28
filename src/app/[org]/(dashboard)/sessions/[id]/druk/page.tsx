import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ChevronLeft } from 'lucide-react';
import { getOrgContext } from '@/lib/org';
import { createServerSupabase } from '@/lib/supabase/server';
import { DocumentPaper } from '@/components/document-paper';
import { PrintButton } from '@/components/print-button';
import { requiredSeats } from '@/lib/quorum';
import { isVotingRole } from '@/lib/roles';
import { plLong } from '@/lib/dates';
import type { AgendaItem } from '@/types/database';

const COLUMNS = 4; // votes side by side on an A4 page
const th = 'border border-zinc-500 px-2 py-1.5 text-left align-bottom font-semibold';
const td = 'border border-zinc-500 px-2 py-1.5';

const chunks = <T,>(list: T[], n: number) => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, (i + 1) * n));

/** Paper set for a sitting without a network: agenda, attendance, voting tables, secret ballots. */
export default async function PaperSetPage({ params }: { params: Promise<{ org: string; id: string }> }) {
  const { org, id } = await params;
  const ctx = await getOrgContext(org);
  if (!ctx) notFound();
  const supabase = await createServerSupabase();
  const { data: session } = await supabase
    .from('sessions')
    .select('id, title, kind, status, scheduled_at, location, term_id, trial_seats, chaired_by, organ:organs(total_seats, quorum_type, quorum_value), term:terms(total_seats)')
    .eq('id', id).eq('organ_id', ctx.organId).maybeSingle();
  if (!session || session.kind === 'circular') notFound();
  const [{ data: { user } }, { data: agenda, error: agendaError }, { data: roster, error: rosterError }] = await Promise.all([
    supabase.auth.getUser(),
    supabase.from('agenda_items').select('*').eq('session_id', id).eq('approval_status', 'approved').order('position'),
    supabase.from('mandates').select('id, role, profile:profiles(full_name)').eq('term_id', session.term_id).eq('is_active', true),
  ]);
  if (ctx.role !== 'admin' && ctx.role !== 'chair' && ctx.role !== 'secretary' && session.chaired_by !== user?.id) notFound();
  if (agendaError || rosterError) throw new Error('paper set: agenda or roster not loaded'); // never print half a list

  const items = (agenda ?? []) as AgendaItem[];
  const names = ((roster ?? []) as unknown as { role: string; profile: { full_name: string } | null }[])
    .filter((m) => isVotingRole(m.role)).map((m) => m.profile?.full_name ?? '-').sort((a, b) => a.localeCompare(b, 'pl'));
  const organ = session.organ as unknown as { total_seats: number; quorum_type: string | null; quorum_value: number | null } | null;
  const seats = session.trial_seats ?? (session.term as unknown as { total_seats: number | null } | null)?.total_seats ?? organ?.total_seats ?? names.length;
  const required = requiredSeats(seats, organ, !!session.trial_seats);
  const numbered = items.map((item, i) => ({ item, no: i + 1 }));
  const voted = numbered.filter(({ item }) => item.item_type === 'resolution' || item.item_type === 'opinion');
  const open = voted.filter(({ item }) => item.vote_type !== 'secret');
  const secret = voted.filter(({ item }) => item.vote_type === 'secret');
  const elections = numbered.filter(({ item }) => item.item_type === 'election');
  // Two spare columns for votes nobody planned (a formal motion, an amendment).
  const tables = chunks<{ no: number; item: AgendaItem } | null>([...open, null, null], COLUMNS);
  const when = `${plLong(new Date(session.scheduled_at))}${session.location ? `, ${session.location}` : ''}`;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3 print:hidden">
        <Link href={`/${org}/sessions/${id}`}
          className="press -ml-2 inline-flex h-9 items-center gap-0.5 rounded-xl pl-1 pr-3 text-[15px] text-indigo-300 hover:bg-zinc-800/40">
          <ChevronLeft className="h-5 w-5" /> Posiedzenie
        </Link>
        <PrintButton />
      </div>
      <p className="text-[14px] text-zinc-400 print:hidden">
        Wydrukuj przed posiedzeniem na wypadek braku internetu. Gdy sieć wróci, zaznacz obecnych i przy każdym punkcie wybierz „Wpisz z kartek”. Protokół powstanie jak zwykle.
      </p>
      <DocumentPaper>
        <header>
          <h1 className="text-[22px] font-bold leading-tight">{session.title}</h1>
          <p className="mt-1 text-[14px]">{ctx.org.name}</p>
          <p className="text-[14px]">{when}</p>
        </header>

        <section className="mt-8">
          <h2 className="text-[17px] font-bold">Porządek obrad</h2>
          {numbered.length ? (
            <ol className="mt-3 space-y-3 text-[14px]">
              {numbered.map(({ item, no }) => (
                <li key={item.id} className="flex gap-3 break-inside-avoid-page">
                  <span className="w-5 shrink-0 text-right">{no}.</span>
                  <div className="min-w-0 [overflow-wrap:anywhere]">
                    <div className="font-semibold">{item.title}</div>
                    {item.vote_question && <div className="italic">{item.vote_question}</div>}
                    {item.description && <div className="mt-1 whitespace-pre-line text-[13px]">{item.description}</div>}
                  </div>
                </li>
              ))}
            </ol>
          ) : <p className="mt-3 text-[14px]">Porządek obrad nie jest jeszcze ustalony.</p>}
        </section>

        <section className="mt-12 break-before-page print:mt-0">
          <h2 className="text-[17px] font-bold">Lista obecności</h2>
          <p className="mt-1 text-[13px]">Kworum: {required} z {seats}. Obecnych: ________ &nbsp; Otwarcie o godz. ________ &nbsp; Zamknięcie o godz. ________</p>
          <table className="mt-3 w-full border-collapse text-[13px]">
            <thead><tr><th className={`${th} w-8`}>Lp.</th><th className={th}>Imię i nazwisko</th><th className={`${th} w-[34%]`}>Podpis</th><th className={`${th} w-[18%]`}>Przyjście / wyjście</th></tr></thead>
            <tbody>
              {names.map((name, i) => (
                <tr key={i} className="h-9 break-inside-avoid"><td className={td}>{i + 1}</td><td className={td}>{name}</td><td className={td} /><td className={td} /></tr>
              ))}
            </tbody>
          </table>
        </section>

        {tables.map((votes, t) => (
          <section key={t} className="mt-12 break-before-page print:mt-0">
            <h2 className="text-[17px] font-bold">Głosowania jawne{tables.length > 1 ? ` (${t + 1} z ${tables.length})` : ''}</h2>
            <p className="mt-1 text-[13px]">Zakreśl: Z – za, P – przeciw, W – wstrzymuję się.</p>
            <table className="mt-3 w-full table-fixed border-collapse text-[12px]">
              <thead>
                <tr>
                  <th className={`${th} w-[30%]`}>Radny / radna</th>
                  {votes.map((v, i) => (
                    <th key={i} className={`${th} [overflow-wrap:anywhere]`}>
                      {v ? <><span className="block">Punkt {v.no}</span><span className="line-clamp-4 font-normal">{v.item.title}</span></> : <span className="block h-16 font-normal">Sprawa:</span>}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {names.map((name, n) => (
                  <tr key={n} className="break-inside-avoid"><td className={td}>{name}</td>
                    {votes.map((_, i) => <td key={i} className={`${td} whitespace-nowrap text-center tracking-[0.5em]`}>Z P W</td>)}
                  </tr>
                ))}
                {['Za', 'Przeciw', 'Wstrzymało się'].map((l) => (
                  <tr key={l} className="break-inside-avoid"><td className={`${td} font-semibold`}>{l}</td>{votes.map((_, i) => <td key={i} className={td} />)}</tr>
                ))}
              </tbody>
            </table>
          </section>
        ))}

        {(secret.length > 0 || elections.length > 0) && (
          <section className="mt-12 break-before-page print:mt-0">
            <h2 className="text-[17px] font-bold">Głosowania tajne: wyniki</h2>
            <p className="mt-1 text-[13px]">Wpisz tylko liczby głosów, bez nazwisk.</p>
            {secret.map(({ item, no }) => (
              <div key={item.id} className="mt-4 break-inside-avoid border border-zinc-500 p-3 text-[13px]">
                <div className="font-semibold">Punkt {no}. {item.title}</div>
                <p className="mt-3">Za: ______ &nbsp; Przeciw: ______ &nbsp; Wstrzymało się: ______ &nbsp; Nieważne: ______</p>
              </div>
            ))}
            {elections.map(({ item, no }) => (
              <div key={item.id} className="mt-4 break-inside-avoid border border-zinc-500 p-3 text-[13px]">
                <div className="font-semibold">Punkt {no}. {item.title} (wybory)</div>
                {[1, 2, 3, 4, 5].map((k) => <p key={k} className="mt-3">Kandydat: ______________________________________ &nbsp; głosów: ______</p>)}
              </div>
            ))}
            <p className="mt-10 text-[13px]">Głosy policzyli: ____________________________________________</p>
          </section>
        )}

        {secret.map(({ item, no }) => (
          <section key={item.id} className="mt-12 break-before-page print:mt-0">
            <h2 className="text-[15px] font-bold">Karty do głosowania tajnego, punkt {no} (do rozcięcia)</h2>
            <div className="mt-3 grid grid-cols-3">
              {names.map((_, i) => (
                <div key={i} className="break-inside-avoid border border-dashed border-zinc-500 p-3 text-[12px]">
                  <div className="line-clamp-3 font-semibold [overflow-wrap:anywhere]">{no}. {item.title}</div>
                  <div className="mt-2 space-y-1 text-[14px]"><div>☐ za</div><div>☐ przeciw</div><div>☐ wstrzymuję się</div></div>
                </div>
              ))}
            </div>
          </section>
        ))}
      </DocumentPaper>
    </div>
  );
}
