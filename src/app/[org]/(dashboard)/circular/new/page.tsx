'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { clsx } from 'clsx';
import { ChevronLeft, FileText, Paperclip, X } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { MAX_MATERIAL_BYTES, uploadMaterial } from '@/lib/materials';
import { broadcastPush } from '@/lib/push-client';
import { Segmented } from '@/components/ui/segmented';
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
  const [planned, setPlanned] = useState(false);
  const [opensAt, setOpensAt] = useState(() => localIn(12));
  /** null = not chosen: minutes are usually only accepted, everything else becomes a resolution. */
  const [resolutionChoice, setResolutionChoice] = useState<boolean | null>(null);
  const makesResolution = resolutionChoice ?? !/protoko[łl]/i.test(title);
  const [closesAt, setClosesAt] = useState(() => localIn(48));
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pick = (list: File[]) => {
    const big = list.find((f) => f.size > MAX_MATERIAL_BYTES);
    setError(big ? `„${big.name}” ma ponad 50 MB.` : null);
    setFiles((cur) => [...cur, ...list.filter((f) => f.size <= MAX_MATERIAL_BYTES)]);
  };

  /** Names of the files that could not be attached. */
  const attach = async (sessionId: string) => {
    if (!files.length) return [];
    const { data } = await createClient().from('agenda_items')
      .select('id, session:sessions(organ:organs(org_id))').eq('session_id', sessionId).limit(1).maybeSingle();
    const item = data as unknown as { id: string; session: { organ: { org_id: string } } } | null;
    const missing: string[] = [];
    for (const f of files) {
      const done = item && await uploadMaterial(f, { orgId: item.session.organ.org_id, sessionId, itemId: item.id })
        .catch(() => null);
      if (!done?.row) missing.push(f.name);
    }
    return missing;
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const deadline = new Date(closesAt);
    if (!title.trim()) return;
    const start = planned ? new Date(opensAt) : null;
    if (start && !(start.getTime() > Date.now())) { setError('Godzina rozpoczęcia już minęła.'); return; }
    if (!(deadline.getTime() > (start?.getTime() ?? Date.now()) + 10 * 60_000)) {
      setError(start ? 'Zakończenie musi być co najmniej 10 minut po rozpoczęciu.' : 'Termin musi być co najmniej 10 minut od teraz.');
      return;
    }
    setBusy(true); setError(null);
    const supabase = createClient();
    const { data, error: failure } = await supabase.rpc('create_circular_vote', {
      p_slug: org, p_title: title, p_body: body, p_secret: secret, p_closes_at: deadline.toISOString(),
      p_opens_at: start?.toISOString() ?? null, p_makes_resolution: makesResolution,
    });
    const made = data as { session: string; vote: string } | null;
    if (failure || !made) {
      setBusy(false);
      setError(failure?.message.includes('not_authorized') ? 'Brak aktywnej kadencji albo uprawnień do jej prowadzenia.' : 'Nie udało się utworzyć głosowania. Spróbuj ponownie.');
      return;
    }
    // Files first: the notification should lead to a page that already has them.
    const missing = await attach(made.session);
    if (!start) broadcastPush('vote_opened', made.vote); // a planned one is announced when it opens
    if (missing.length) alert(`Głosowanie jest ${start ? 'zaplanowane' : 'otwarte'}, ale bez załącznika: ${missing.join(', ')}. Dodaj go teraz na stronie głosowania.`);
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
        </div>

        <div>
          <div className={label}>Załączniki <span className="font-normal text-zinc-600">(opcjonalnie)</span></div>
          {files.length > 0 && (
            <ul className="mb-2 space-y-1.5">
              {files.map((f, i) => (
                <li key={`${f.name}-${i}`} className="flex items-center gap-2.5 rounded-xl bg-zinc-800/50 pl-3 ring-1 ring-zinc-800">
                  <FileText className="h-4 w-4 shrink-0 text-indigo-300" />
                  <span className="min-w-0 flex-1 truncate text-[14px] text-zinc-200">{f.name}</span>
                  <button type="button" disabled={busy} onClick={() => setFiles((cur) => cur.filter((_, n) => n !== i))} aria-label={`Usuń ${f.name}`}
                    className="press flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-zinc-500 hover:text-red-400">
                    <X className="h-4 w-4" />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <label className="press flex h-12 cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed border-zinc-700 text-[15px] font-medium text-indigo-300 focus-within:ring-2 focus-within:ring-indigo-500/40 hover:border-zinc-500">
            <Paperclip className="h-4 w-4" /> Dodaj plik
            <input type="file" multiple disabled={busy} className="sr-only"
              onChange={(e) => { const picked = Array.from(e.target.files ?? []); e.target.value = ''; pick(picked); }} />
          </label>
          <p className="mt-1.5 px-1 text-[12px] text-zinc-500">Powiadomienie wyjdzie dopiero po wgraniu plików.</p>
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

        <Segmented label="Uchwała po przyjęciu" value={makesResolution ? 'yes' : 'no'} onChange={(v) => setResolutionChoice(v === 'yes')}
          options={[{ value: 'yes', label: 'Utwórz szkic' }, { value: 'no', label: 'Nie twórz' }]}
          hint={makesResolution ? 'Szkic dostanie kolejny numer.' : 'Numer nie zostanie zajęty. Uchwałę możesz utworzyć później na stronie głosowania.'} />

        <div>
          <Segmented label="Rozpoczęcie" value={planned ? 'later' : 'now'} onChange={(v) => setPlanned(v === 'later')}
            options={[{ value: 'now', label: 'Od razu' }, { value: 'later', label: 'O wybranej godzinie' }]} />
          {planned && (
            <>
              <input id="c-start" aria-label="Data i godzina rozpoczęcia" type="datetime-local" required value={opensAt}
                onChange={(e) => setOpensAt(e.target.value)} className={clsx(field, 'mt-2')} />
              <p className="mt-1.5 px-1 text-[12px] text-zinc-500">Głosowanie otworzy się samo i wtedy wyjdą powiadomienia. Treść i pliki radni zobaczą wcześniej.</p>
            </>
          )}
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
            {busy ? 'Zapisywanie…' : planned ? 'Zaplanuj głosowanie' : 'Otwórz głosowanie'}
          </button>
        </div>
      </form>
    </div>
  );
}
