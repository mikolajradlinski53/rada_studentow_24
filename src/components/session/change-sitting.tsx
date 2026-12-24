'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { CalendarX, Pencil, RotateCcw } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { failed } from '@/lib/notify';
import { broadcastPush } from '@/lib/push-client';
import { plInputs, plInstant } from '@/lib/dates';
import { Segmented } from '@/components/ui/segmented';
import type { Session, SessionMode } from '@/types/database';

export const MODES: readonly { value: SessionMode; label: string }[] = [
  { value: 'in_person', label: 'Stacjonarnie' },
  { value: 'remote', label: 'Zdalnie' },
  { value: 'hybrid', label: 'Hybrydowo' },
];

const field = 'h-12 w-full rounded-xl border border-zinc-700 bg-zinc-800/80 px-4 text-[16px] text-zinc-100 placeholder-zinc-600 outline-none transition-colors focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/30';
const label = 'block px-1 text-[13px] font-medium text-zinc-400';
const quiet = 'press inline-flex h-10 items-center gap-1.5 rounded-xl border border-zinc-700 px-3.5 text-[13px] font-medium text-zinc-200 disabled:opacity-50';

/** Before the start: new date, place or name, or no sitting at all (migration 063). */
export function ChangeSitting({ session, answers }: {
  session: Pick<Session, 'id' | 'title' | 'scheduled_at' | 'location' | 'mode' | 'trial_seats'>;
  /** How many people have already said whether they will come. */
  answers: number;
}) {
  const router = useRouter();
  const was = plInputs(new Date(session.scheduled_at));
  const [open, setOpen] = useState<'change' | 'cancel' | null>(null);
  const [mode, setMode] = useState<SessionMode>(session.mode);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const toggle = (what: 'change' | 'cancel') => { setError(null); setOpen(open === what ? null : what); };

  const change = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const text = (name: string) => String(form.get(name) ?? '').trim();
    const [date, time] = [text('date'), text('time')];
    const moved = date !== was.date || time !== was.time;
    if (moved && answers > 0 && !session.trial_seats
      && !confirm('Zmienić termin? Dotychczasowe odpowiedzi „Będę” i „Nie będę” znikną, radni odpowiedzą jeszcze raz.')) return;
    setBusy(true); setError(null);
    const { error: err } = await createClient().rpc('change_session', {
      p_session_id: session.id, p_title: text('title'), p_location: text('location'), p_mode: mode,
      // Unmoved: the exact old instant, the form has no seconds.
      p_at: moved ? plInstant(date, time) : session.scheduled_at,
    });
    setBusy(false);
    if (err) {
      setError(err.message.includes('date_in_past') ? 'Ten termin już minął.'
        : err.message.includes('title_required') ? 'Podaj nazwę posiedzenia.'
        : err.message.includes('session_started') ? 'Posiedzenie już się zaczęło albo zostało odwołane. Odśwież stronę.'
        : 'Nie udało się zapisać zmian. Sprawdź połączenie i spróbuj ponownie.');
      return;
    }
    if (moved || mode !== session.mode || text('location') !== (session.location ?? '')) broadcastPush('session_changed', session.id);
    setOpen(null);
    router.refresh();
  };

  const cancel = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const reason = String(new FormData(e.currentTarget).get('reason') ?? '');
    setBusy(true); setError(null);
    const { error: err } = await createClient().rpc('cancel_session', { p_session_id: session.id, p_cancel: true, p_reason: reason });
    setBusy(false);
    if (err) {
      setError(err.message.includes('wrong_step') ? 'Posiedzenie już się zaczęło albo zostało odwołane. Odśwież stronę.'
        : 'Nie udało się odwołać posiedzenia. Sprawdź połączenie i spróbuj ponownie.');
      return;
    }
    broadcastPush('session_cancelled', session.id);
    router.refresh();
  };

  return (
    <>
      <button onClick={() => toggle('change')} aria-expanded={open === 'change'} className={`${quiet} hover:border-zinc-500`}>
        <Pencil className="h-4 w-4" /> Zmień termin lub miejsce
      </button>
      {!session.trial_seats && ( // a trial is simply deleted
        <button onClick={() => toggle('cancel')} aria-expanded={open === 'cancel'} className={`${quiet} hover:border-red-800 hover:text-red-400`}>
          <CalendarX className="h-4 w-4" /> Odwołaj
        </button>
      )}

      {open === 'change' && (
        <form onSubmit={change} onChange={() => setError(null)} aria-label="Zmiana posiedzenia" className="w-full space-y-4 rounded-2xl border border-zinc-800 bg-zinc-900/50 p-4">
          <div className="space-y-2">
            <label htmlFor="change-title" className={label}>Nazwa</label>
            <input id="change-title" name="title" required maxLength={300} defaultValue={session.title} autoComplete="off" className={field} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-2">
              <label htmlFor="change-date" className={label}>Data</label>
              <input id="change-date" name="date" type="date" required defaultValue={was.date} className={field} />
            </div>
            <div className="space-y-2">
              <label htmlFor="change-time" className={label}>Godzina</label>
              <input id="change-time" name="time" type="time" required defaultValue={was.time} className={field} />
            </div>
          </div>
          <Segmented label="Tryb" options={MODES} value={mode} onChange={setMode} />
          <div className="space-y-2">
            <label htmlFor="change-location" className={label}>Miejsce <span className="font-normal text-zinc-600">(opcjonalnie)</span></label>
            <input id="change-location" name="location" defaultValue={session.location ?? ''} className={field} />
          </div>
          {error && <p role="alert" className="px-1 text-sm text-red-400">{error}</p>}
          <button type="submit" disabled={busy}
            className="press h-11 w-full rounded-xl bg-indigo-600 text-[15px] font-semibold text-white hover:bg-indigo-500 disabled:opacity-50">
            {busy ? 'Zapisywanie…' : 'Zapisz i powiadom radnych'}
          </button>
        </form>
      )}

      {open === 'cancel' && (
        <form onSubmit={cancel} aria-label="Odwołanie posiedzenia" className="w-full space-y-3 rounded-2xl border border-zinc-800 bg-zinc-900/50 p-4">
          <label htmlFor="cancel-reason" className={label}>Powód <span className="font-normal text-zinc-600">(opcjonalnie)</span></label>
          <textarea id="cancel-reason" name="reason" rows={2} maxLength={300} placeholder="np. choroba prowadzącego, nowy termin podamy jutro"
            className="w-full rounded-xl border border-zinc-700 bg-zinc-800/80 px-4 py-3 text-[16px] text-zinc-100 placeholder-zinc-600 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/30" />
          <p className="px-1 text-[13px] leading-relaxed text-zinc-500">
            Powód zobaczy tylko rada. Porządek obrad i materiały zostaną, posiedzenie można potem przywrócić.
          </p>
          {error && <p role="alert" className="px-1 text-sm text-red-400">{error}</p>}
          <button type="submit" disabled={busy}
            className="press h-11 w-full rounded-xl bg-red-600 text-[15px] font-semibold text-white hover:bg-red-500 disabled:opacity-50">
            {busy ? 'Odwoływanie…' : 'Odwołaj posiedzenie'}
          </button>
        </form>
      )}
    </>
  );
}

/** Brings a called-off sitting back as planned; the chair can then move it. */
export function RestoreSitting({ sessionId }: { sessionId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const restore = async () => {
    if (!confirm('Przywrócić posiedzenie? Radni dostaną powiadomienie z terminem.')) return;
    setBusy(true);
    const { error } = await createClient().rpc('cancel_session', { p_session_id: sessionId, p_cancel: false });
    setBusy(false);
    if (failed(error, 'Nie udało się przywrócić posiedzenia. Odśwież stronę.')) return;
    broadcastPush('session_changed', sessionId);
    router.refresh();
  };
  return (
    <button onClick={restore} disabled={busy} className={`${quiet} hover:border-zinc-500`}>
      <RotateCcw className="h-4 w-4" /> {busy ? 'Przywracanie…' : 'Przywróć posiedzenie'}
    </button>
  );
}
