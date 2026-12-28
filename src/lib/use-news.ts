'use client';

import { useEffect, useState } from 'react';
import type { AgendaItem } from '@/types/database';

type Seen = Record<string, { text: string; files: string[] }>;
type Stored = { base: Seen; last: Seen; at: number };
export type News = { items: Record<string, 'new' | 'changed'>; files: Set<string> };

const VISIT_MS = 30 * 60_000; // a reload within this time is still the same visit
const NOTHING: News = { items: {}, files: new Set() };

const look = (items: AgendaItem[]): Seen => Object.fromEntries(items.map((i) => [i.id, {
  text: JSON.stringify([i.title, i.item_type, i.description ?? '', i.vote_question ?? '']),
  files: (i.attachments ?? []).map((f) => f.id),
}]));

/** What changed on the agenda since the last visit on this device. Kept only here: nobody learns who read what. */
export function useNews(sessionId: string, items: AgendaItem[], on: boolean): News {
  const [news, setNews] = useState<News>(NOTHING);
  const [first] = useState(items); // as the page was opened
  useEffect(() => {
    if (!on) return;
    const id = setTimeout(() => {
      const key = `agenda-seen-${sessionId}`;
      const now = look(first);
      try {
        const old = JSON.parse(localStorage.getItem(key) ?? 'null') as Stored | null;
        const base = !old ? now : Date.now() - old.at > VISIT_MS ? old.last : old.base;
        const found: News = { items: {}, files: new Set() };
        for (const [item, cur] of Object.entries(now)) {
          const before = base[item];
          if (!before) { found.items[item] = 'new'; continue; } // its files go without saying
          if (before.text !== cur.text) found.items[item] = 'changed';
          cur.files.filter((f) => !before.files.includes(f)).forEach((f) => found.files.add(f));
        }
        localStorage.setItem(key, JSON.stringify({ base, last: now, at: Date.now() } satisfies Stored));
        setNews(found);
      } catch { /* no storage: no marks */ }
    }, 0);
    return () => clearTimeout(id);
  }, [sessionId, first, on]);
  return news;
}
