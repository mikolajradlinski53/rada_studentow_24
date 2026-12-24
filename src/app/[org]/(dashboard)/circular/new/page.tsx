'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { clsx } from 'clsx';
import { ChevronLeft } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { broadcastPush } from '@/lib/push-client';
import { SimilarResolutions } from '@/components/session/similar-resolutions';

const field = 'h-12 w-full rounded-xl border border-zinc-700 bg-zinc-800/80 px-4 text-[16px] text-zinc-100 placeholder-zinc-600 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/30';
const label = 'mb-2 block px-1 text-[13px] font-medium text-zinc-400';

/** <input type="datetime-local"> value for now + hours, in the device's local time. */
function localIn(hours: number) {
  const d = new Date(Date.now() + hours * 3600_000);
  d.setMinutes(0, 0, 0);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const PRESETS = [{ h: 24, l: '24 h' }, { h: 48, l: '48 h' }, { h: 72, l: '3 dni' }, { h: 168, l: '7 dni' }];

export default function NewCircularVotePage() {
  const router = useRouter();
  const { org } = useParams<{ org: string }>();
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [secret, setSecret] = useState(false);
  const [closesAt, setClosesAt] = useState(() => localIn(48));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const deadline = new Date(closesAt);
    if (!title.trim()) return;
    if (!(deadline.getTime() > Date.now() + 10 * 60_000)) { setError('Termin musi być co najmniej 10 minut od teraz.'); return; }
    setBusy(true); setError(null);
    const supabase = createClient();
    const { data, error: failure } = await supabase.rpc('create_circular_vote', {
      p_slug: org, p_title: title, p_body: body, p_secret: secret, p_closes_at: deadline.toISOString(),
    });
    const made = data as { session: string; vote: string } | null;
    if (failure || !made) {
      setBusy(false);
      setError(failure?.message.includes('not_authorized') ? 'Brak aktywnej kadencji albo uprawnień do jej prowadzenia.' : 'Nie udało się utworzyć głosowania. Spróbuj ponownie.');
      return;
    }
    broadcastPush('vote_opened', made.vote);
    router.push(`/${org}/circular/${made.session}`);
  };

  return (
    <div className="max-w-lg">
      <Link href={`/${org}/sessions`}
        className="press -ml-2 mb-3 inline-flex h-9 items-center gap-0.5 rounded-xl pl-1 pr-3 text-[15px] text-indigo-300 hover:bg-zinc-800/40">
        <ChevronLeft className="h-5 w-5" /> Posiedzenia
      </Link>
      <h1 className="text-[22px] font-semibold tracking-tight text-zinc-50">Głosowanie obiegowe</h1>
      <p className="mt-1 text-sm text-zinc-500">Radni głosują zdalnie do wybranego terminu. Obowiązuje kworum: musi zagłosować ponad połowa składu.</p>

      <form onSubmit={submit} className="mt-6 space-y-6">
        <div>
          <label htmlFor="c-title" className={label}>W sprawie</label>
          <input id="c-title" required value={title} onChange={(e) => setTitle(e.target.value)} maxLength={300}
            placeholder="np. przyjęcia budżetu Juwenaliów 2027" className={field} />
          <div className="mt-2"><SimilarResolutions title={title} /></div>
        </div>
        <div>
          <label htmlFor="c-body" className={label}>Projekt uchwały / uzasadnienie <span className="font-normal text-zinc-600">(opcjonalnie)</span></label>
          <textarea id="c-body" rows={6} value={body} onChange={(e) => setBody(e.target.value)}
            className="w-full rounded-xl border border-zinc-700 bg-zinc-800/80 px-4 py-3 text-[16px] leading-relaxed text-zinc-100 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/30" />
          <p className="mt-1.5 px-1 text-[12px] text-zinc-500">Załączniki (PDF itp.) dodasz na stronie głosowania zaraz po utworzeniu.</p>
        </div>

        <div>
          <div className={label}>Rodzaj</div>
          <div role="radiogroup" aria-label="Rodzaj głosowania" className="grid grid-cols-2 rounded-xl bg-zinc-900 p-1 ring-1 ring-zinc-800">
            {[{ v: false, l: 'Jawne' }, { v: true, l: 'Tajne' }].map((o) => (
              <button key={o.l} type="button" role="radio" aria-checked={secret === o.v} onClick={() => setSecret(o.v)}
                className={clsx('h-10 rounded-lg text-[14px] font-medium transition-colors',
                  secret === o.v ? 'bg-zinc-700/80 text-zinc-50 shadow-sm' : 'text-zinc-400 hover:text-zinc-200')}>
                {o.l}
              </button>
            ))}
          </div>
        </div>

        <div>
          <label htmlFor="c-deadline" className={label}>Termin zakończenia</label>
          <div className="mb-2 flex flex-wrap gap-1.5">
            {PRESETS.map((p) => (
              <button key={p.h} type="button" onClick={() => setClosesAt(localIn(p.h))}
                className="press h-9 rounded-full bg-zinc-800 px-3.5 text-[13px] font-medium text-zinc-300 hover:bg-zinc-700">
                za {p.l}
              </button>
            ))}
          </div>
          <input id="c-deadline" type="datetime-local" required suppressHydrationWarning value={closesAt} onChange={(e) => setClosesAt(e.target.value)} className={field} />
          <p className="mt-1.5 px-1 text-[12px] text-zinc-500">Po terminie głosowanie zamknie się samo i policzy wynik.</p>
        </div>

        {error && <p role="alert" className="px-1 text-sm text-red-400">{error}</p>}
        <div className="grid grid-cols-[1fr_2fr] gap-2.5">
          <button type="button" onClick={() => router.back()}
            className="press h-12 rounded-xl border border-zinc-700 text-[15px] text-zinc-300 hover:border-zinc-500">Anuluj</button>
          <button type="submit" disabled={busy || !title.trim()}
            className="press h-12 rounded-xl bg-indigo-600 text-[15px] font-semibold text-white hover:bg-indigo-500 disabled:opacity-50">
            {busy ? 'Otwieranie…' : 'Otwórz głosowanie'}
          </button>
        </div>
      </form>
    </div>
  );
}
