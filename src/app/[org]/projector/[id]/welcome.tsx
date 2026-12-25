'use client';

import { CalendarDays, MapPin } from 'lucide-react';
import { Qr } from '@/components/ui/qr';
import { startsInText, useNow } from '@/components/session/starts-in';
import { plLong } from '@/lib/dates';
import type { AgendaItem, Session } from '@/types/database';

const SHOWN = 8;
const two = (n: number) => String(n).padStart(2, '0');

/** On the beamer while people are coming in: the clock, the agenda and the way into the app. */
export function Welcome({ session, items, link }: { session: Session; items: AgendaItem[]; link: string }) {
  const now = useNow(1000);
  const left = now === null ? null : Math.ceil((new Date(session.scheduled_at).getTime() - now) / 1000);
  const h = Math.floor((left ?? 0) / 3600), m = Math.floor(((left ?? 0) % 3600) / 60), s = (left ?? 0) % 60;
  return (
    <div className="grid w-full max-w-[1600px] grid-cols-[1fr_auto] items-center gap-20">
      <div className="min-w-0">
        {left !== null && left > 0 ? (
          <>
            <div className="text-2xl font-medium text-indigo-300">Zaczynamy {left < 86_400 ? 'za' : ''}</div>
            <div className="mt-2 text-[8.5rem] font-semibold leading-none tracking-tight tabular-nums">
              {left < 86_400 ? (h ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`) : startsInText(new Date(session.scheduled_at), now!)}
            </div>
          </>
        ) : (
          <div className="text-[6.5rem] font-semibold leading-none tracking-tight">{left === null ? ' ' : 'Zaraz zaczynamy'}</div>
        )}
        <p className="mt-8 flex items-center gap-3 text-2xl text-zinc-300"><CalendarDays className="h-6 w-6 shrink-0 text-zinc-500" aria-hidden /> {plLong(new Date(session.scheduled_at))}</p>
        {session.location && <p className="mt-3 flex items-center gap-3 text-2xl text-zinc-300"><MapPin className="h-6 w-6 shrink-0 text-zinc-500" aria-hidden /> {session.location}</p>}
        {items.length > 0 && (
          <div className="mt-12">
            <h2 className="text-xl font-medium text-zinc-500">Porządek obrad</h2>
            <ol className="mt-4 space-y-2.5">
              {items.slice(0, SHOWN).map((item, i) => (
                <li key={item.id} className="flex gap-4 text-2xl text-zinc-200">
                  <span className="w-9 shrink-0 text-right tabular-nums text-zinc-500">{i + 1}.</span>
                  <span className="line-clamp-2">{item.title}</span>
                </li>
              ))}
            </ol>
            {items.length > SHOWN && <p className="mt-3 pl-[3.25rem] text-xl text-zinc-500">i jeszcze {items.length - SHOWN}</p>}
          </div>
        )}
      </div>
      <div className="w-[26rem] text-center">
        <Qr text={link} label="Kod QR do posiedzenia w aplikacji" className="w-full rounded-3xl" />
        <p className="mt-5 text-2xl font-medium leading-snug text-zinc-200">Zeskanuj telefonem i wejdź na posiedzenie</p>
      </div>
    </div>
  );
}
