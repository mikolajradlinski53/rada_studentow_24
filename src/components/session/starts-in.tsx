'use client';

import { useEffect, useState } from 'react';
import { plRelativeDay } from '@/lib/dates';
import { plural } from '@/lib/plural';

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;

/** Ticks on the device only: null on the server and in the first render. */
export function useNow(everyMs: number) {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const first = setTimeout(tick, 0);
    const id = setInterval(tick, everyMs);
    return () => { clearTimeout(first); clearInterval(id); };
  }, [everyMs]);
  return now;
}

/** "za 3 dni", "jutro", "za 5 godz.", "za 12 min" */
export function startsInText(at: Date, now: number) {
  const ms = at.getTime() - now;
  if (ms <= 0) return 'zaraz początek';
  if (ms < HOUR) return `za ${Math.ceil(ms / MIN)} min`;
  if (ms < 12 * HOUR) return `za ${Math.round(ms / HOUR)} godz.`;
  const rel = plRelativeDay(at, new Date(now));
  if (rel) return rel.toLowerCase();
  const days = Math.max(2, Math.round(ms / DAY));
  return `za ${days} ${plural(days, 'dzień', 'dni', 'dni')}`;
}

export function StartsIn({ at }: { at: string }) {
  const now = useNow(30_000);
  if (now === null) return <span className="invisible" aria-hidden>za 0 dni</span>;
  return <>{startsInText(new Date(at), now)}</>;
}
