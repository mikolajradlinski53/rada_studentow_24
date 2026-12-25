'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter, useParams, useSearchParams } from 'next/navigation';
import { CalendarSearch, ChevronLeft } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { FIXED_AGENDA, previousAgenda, type AgendaStart, type DraftItem } from '@/lib/agenda-templates';
import { broadcastPush } from '@/lib/push-client';
import { failed } from '@/lib/notify';
import { plInstant } from '@/lib/dates';
import { MODES } from '@/components/session/change-sitting';
import { Segmented } from '@/components/ui/segmented';
import type { SessionMode } from '@/types/database';

const TYPES = [
  { value: 'regular', label: 'Zwyczajne' },
  { value: 'extraordinary', label: 'Nadzwyczajne' },
] as const;

const AGENDAS: { value: AgendaStart; label: string }[] = [
  { value: 'fixed', label: 'Stałe punkty' }, { value: 'previous', label: 'Jak ostatnio' }, { value: 'empty', label: 'Pusty' },
];

const field = 'h-12 w-full rounded-xl border border-zinc-700 bg-zinc-800/80 px-4 text-[16px] text-zinc-100 placeholder-zinc-600 outline-none transition-colors focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/30';

export default function NewSessionPage() {
  const router = useRouter();
  const { org: orgSlug } = useParams<{ org: string }>();
  // Dates chosen together with the council (Ankiety) arrive in the address.
  const query = useSearchParams();
  const pollId = /^[0-9a-f-]{36}$/.test(query.get('ankieta') ?? '') ? query.get('ankieta') : null;
  const date = /^\d{4}-\d\d-\d\d$/.test(query.get('data') ?? '') ? query.get('data')! : undefined;
  const time = /^\d\d:\d\d$/.test(query.get('godzina') ?? '') ? query.get('godzina')! : '17:00';
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [type, setType] = useState<(typeof TYPES)[number]['value']>('regular');
  const [trial, setTrial] = useState(false);
  const [mode, setMode] = useState<SessionMode>('in_person');

  const [agenda, setAgenda] = useState<AgendaStart>('fixed');
  const [previous, setPrevious] = useState<{ title: string; items: DraftItem[] } | null>(null);
  useEffect(() => {
    let live = true;
    previousAgenda(createClient(), orgSlug).then((p) => { if (live) setPrevious(p); });
    return () => { live = false; };
  }, [orgSlug]);
  const items = agenda === 'fixed' ? FIXED_AGENDA : agenda === 'previous' ? previous?.items ?? [] : [];

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setLoading(true);
    setError(null);

    const form = new FormData(e.currentTarget);
    const supabase = createClient();

    const { data: { user } } = await supabase.auth.getUser();
    if (!user) { setError('Sesja wygasła. Zaloguj się ponownie.'); setLoading(false); return; }

    // Active term + organ of THIS org (scoped by slug), so a multi-org user
    // always creates the session in the org whose page they're on.
    const { data: term, error: termError } = await supabase
      .from('terms')
      .select('id, organ_id, organs!inner(org_id, organizations!inner(slug))')
      .eq('organs.organizations.slug', orgSlug)
      .eq('is_active', true)
      .limit(1)
      .maybeSingle();

    if (!term) {
      setError(termError ? 'Nie udało się połączyć z bazą. Spróbuj ponownie.' : 'Brak aktywnej kadencji dla tej organizacji.');
      setLoading(false);
      return;
    }

    const scheduledAt = plInstant(String(form.get('date')), String(form.get('time')));

    const { data: session, error: insertError } = await supabase
      .from('sessions')
      .insert({
        organ_id: term.organ_id,
        term_id: term.id,
        title: (form.get('title') as string).trim(),
        session_type: type,
        mode,
        // In-person sittings default to chair-run roll call; remote/hybrid to self.
        attendance_mode: mode === 'in_person' ? 'chair' : 'self',
        scheduled_at: scheduledAt,
        location: ((form.get('location') as string) || '').trim() || null,
        status: 'scheduled',
        trial_seats: trial ? Number(form.get('trial_seats')) : null,
        chaired_by: user.id,
        created_by: user.id,
      })
      .select('id')
      .single();

    if (insertError) {
      console.error(insertError);
      setError('Nie udało się utworzyć posiedzenia. Sprawdź połączenie i spróbuj ponownie.');
      setLoading(false);
      return;
    }

    if (pollId) {
      const { error: pollError } = await supabase.from('polls').update({ session_id: session.id, closed_at: new Date().toISOString() }).eq('id', pollId);
      failed(pollError, 'Posiedzenie jest utworzone, ale nie udało się zakończyć ankiety o termin. Zakończ ją w Ankietach.');
    }

    if (items.length) {
      const { data: added, error: agendaError } = await supabase.from('agenda_items')
        .insert(items.map((item, i) => ({ ...item, session_id: session.id, position: i + 1 }))).select('id, approval_status');
      // The sitting exists either way: say so and let them add the items by hand.
      failed(agendaError, 'Posiedzenie jest utworzone, ale nie udało się dodać punktów porządku obrad. Dodaj je na następnym ekranie.');
      const pending = added?.find((a) => a.approval_status === 'pending');
      if (pending) broadcastPush('agenda_review', pending.id); // one notice for the whole agenda
    }

    router.push(`/${orgSlug}/sessions/${session.id}`);
  };

  return (
    <div className="max-w-lg">
      <Link href={`/${orgSlug}/sessions`}
        className="press -ml-2 mb-3 inline-flex h-9 items-center gap-0.5 rounded-xl pl-1 pr-3 text-[15px] text-indigo-300 hover:bg-zinc-800/40">
        <ChevronLeft className="h-5 w-5" /> Posiedzenia
      </Link>
      <h1 className="mb-4 text-[22px] font-semibold tracking-tight text-zinc-50">Nowe posiedzenie</h1>
      <div role="tablist" aria-label="Rodzaj" className="mb-6 grid grid-cols-2 rounded-xl bg-zinc-900 p-1 ring-1 ring-zinc-800">
        <span role="tab" aria-selected className="flex h-10 items-center justify-center rounded-lg bg-zinc-700/80 text-[14px] font-medium text-zinc-50 shadow-sm">Posiedzenie</span>
        <Link href={`/${orgSlug}/circular/new`} role="tab" aria-selected={false}
          className="flex h-10 items-center justify-center rounded-lg text-[14px] font-medium text-zinc-400 hover:text-zinc-200">Głosowanie obiegowe</Link>
      </div>

      <form onSubmit={handleSubmit} className="space-y-6">
        <div className="space-y-2">
          <label htmlFor="title" className="block px-1 text-[13px] font-medium text-zinc-400">Nazwa</label>
          <input id="title" name="title" type="text" required autoComplete="off"
            placeholder="np. IV Posiedzenie RUSS 2026/2027" className={field} />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-2">
            <label htmlFor="date" className="block px-1 text-[13px] font-medium text-zinc-400">Data</label>
            <input id="date" name="date" type="date" required defaultValue={date} className={field} />
          </div>
          <div className="space-y-2">
            <label htmlFor="time" className="block px-1 text-[13px] font-medium text-zinc-400">Godzina</label>
            <input id="time" name="time" type="time" required defaultValue={time} className={field} />
          </div>
        </div>

        {!pollId && (
          <Link href={`/${orgSlug}/polls?terminy=1`} className="press -mt-3 inline-flex h-9 items-center gap-1.5 rounded-xl px-1 text-[14px] font-medium text-indigo-300 hover:text-indigo-200">
            <CalendarSearch className="h-4 w-4" /> Nie wiesz kiedy? Dobierz termin z radnymi
          </Link>
        )}

        <Segmented label="Typ" options={TYPES} value={type} onChange={setType} />
        <Segmented label="Tryb" options={MODES} value={mode} onChange={setMode}
          hint={mode === 'in_person' ? 'Obecność zaznacza prowadzący.' : 'Radni sami potwierdzają obecność w aplikacji.'} />

        <div className="space-y-2">
          <label htmlFor="location" className="block px-1 text-[13px] font-medium text-zinc-400">
            Miejsce <span className="font-normal text-zinc-600">(opcjonalnie)</span>
          </label>
          <input id="location" name="location" type="text" placeholder="np. Sala Senatu, bud. A" className={field} />
        </div>

        <div>
          <Segmented label="Porządek obrad na start" options={previous ? AGENDAS : AGENDAS.filter((a) => a.value !== 'previous')} value={agenda} onChange={setAgenda}
            hint={agenda === 'previous' && previous ? `Z posiedzenia „${previous.title}”, bez treści projektów. Zbędne punkty usuniesz na następnym ekranie.`
              : agenda === 'empty' ? 'Punkty dodasz na następnym ekranie.' : 'Resztę dodasz na następnym ekranie.'} />
          {items.length > 0 && (
            <ol key={agenda} aria-label="Punkty na start" className="rise-list mt-3 space-y-2 rounded-2xl border border-zinc-800 bg-zinc-900/50 px-4 py-3.5 text-[14px] text-zinc-300">
              {items.map((item, i) => (
                <li key={i} className="flex gap-2.5"><span className="w-5 shrink-0 text-right tabular-nums text-zinc-500">{i + 1}.</span><span className="min-w-0 [overflow-wrap:anywhere]">{item.title}</span></li>
              ))}
            </ol>
          )}
        </div>

        <div className="rounded-2xl border border-zinc-800 bg-zinc-900/50 p-4">
          <label className="flex cursor-pointer items-start gap-3">
            <input type="checkbox" checked={trial} onChange={(e) => setTrial(e.target.checked)}
              className="mt-0.5 h-5 w-5 shrink-0 rounded accent-indigo-600" />
            <span>
              <span className="block text-[15px] font-medium text-zinc-100">Posiedzenie próbne</span>
              <span className="mt-0.5 block text-[13px] leading-relaxed text-zinc-500">
                Trening bez skutków: nie tworzy uchwał, nie liczy się do frekwencji i można je potem usunąć.
              </span>
            </span>
          </label>
          {trial && (
            <div className="mt-4 space-y-2">
              <label htmlFor="trial_seats" className="block px-1 text-[13px] font-medium text-zinc-400">Ilu radnych bierze udział</label>
              <input id="trial_seats" name="trial_seats" type="number" min={2} max={100} required defaultValue={5} inputMode="numeric" className={field} />
              <p className="px-1 text-[13px] text-zinc-500">
                Od tej liczby zależy kworum. Powiadomienia dostaną tylko osoby, które klikną „Będę” albo są na liście obecności.
              </p>
            </div>
          )}
        </div>

        {error && <p role="alert" className="px-1 text-sm text-red-400">{error}</p>}

        <div className="grid grid-cols-[1fr_2fr] gap-2.5 pt-2">
          <button type="button" onClick={() => router.back()}
            className="press h-12 rounded-xl border border-zinc-700 text-[15px] text-zinc-300 hover:border-zinc-500">
            Anuluj
          </button>
          <button type="submit" disabled={loading}
            className="press h-12 rounded-xl bg-indigo-600 text-[15px] font-semibold text-white hover:bg-indigo-500 disabled:opacity-50">
            {loading ? 'Tworzenie…' : 'Utwórz posiedzenie'}
          </button>
        </div>
      </form>
    </div>
  );
}
