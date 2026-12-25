import { plural } from '@/lib/plural';

/** What term_summary() returns (migration 066): counts only, no names. */
export type TermSummary = {
  sittings: number; longest_min: number | null; total_min: number | null; attendance: number | null; resolutions: number;
  votes: number; unanimous: number; speeches: number; amendments: number;
};
export type StatKey = keyof TermSummary;
export type CardFormat = 'post' | 'story';

const time = (min: number) => (min < 60 ? `${min} min` : `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ''}`);
const hours = (min: number) => (min < 60 ? `${min} min` : `${Math.round(min / 60)} h`);

/** In the order they are worth bragging about. */
export const STATS: { key: StatKey; name: string; value: (n: number) => string; label: (n: number) => string }[] = [
  { key: 'resolutions', name: 'Uchwały', value: String, label: (n) => plural(n, 'uchwała', 'uchwały', 'uchwał') },
  { key: 'attendance', name: 'Frekwencja', value: (n) => `${n}%`, label: () => 'frekwencji' },
  { key: 'longest_min', name: 'Najdłuższe posiedzenie', value: time, label: () => 'trwało najdłuższe posiedzenie' },
  { key: 'votes', name: 'Głosowania', value: String, label: (n) => plural(n, 'głosowanie', 'głosowania', 'głosowań') },
  { key: 'sittings', name: 'Posiedzenia', value: String, label: (n) => plural(n, 'posiedzenie', 'posiedzenia', 'posiedzeń') },
  { key: 'total_min', name: 'Czas obrad', value: hours, label: () => 'razem na sali' },
  { key: 'speeches', name: 'Wystąpienia', value: String, label: (n) => plural(n, 'zabranie głosu', 'zabrania głosu', 'zabrań głosu') },
  { key: 'unanimous', name: 'Jednomyślne', value: String, label: (n) => plural(n, 'głosowanie jednomyślne', 'głosowania jednomyślne', 'głosowań jednomyślnych') },
  { key: 'amendments', name: 'Poprawki', value: String, label: (n) => plural(n, 'przyjęta poprawka', 'przyjęte poprawki', 'przyjętych poprawek') },
];
export const MAX_STATS = 4;

export const SIZE: Record<CardFormat, { w: number; h: number }> = { post: { w: 1080, h: 1350 }, story: { w: 1080, h: 1920 } };

function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * Draws the picture. `t` runs 0..1: the numbers count up and the seats of the
 * chamber fill, as many of them as people came (all, when attendance isn't shown).
 */
export function drawSummary(ctx: CanvasRenderingContext2D, o: {
  format: CardFormat; accent: string; font: string; org: string; term: string; headline: string; data: TermSummary; stats: StatKey[]; t: number;
}) {
  const { w, h } = SIZE[o.format];
  const story = o.format === 'story';
  const bg = /^#[0-9a-f]{6}$/i.test(o.accent) ? o.accent : '#2563eb';
  const l = luminance(bg);
  const ink = 1.05 / (l + 0.05) >= (l + 0.05) / 0.0534 ? '#ffffff' : '#0b0b0d'; // whichever reads better on the council's colour
  const x = 84, inner = w - 2 * x;
  const font = (weight: number, size: number) => { ctx.font = `${weight} ${size}px ${o.font}`; };
  /** Down to the width, never cut. */
  const fit = (text: string, weight: number, size: number, max: number) => {
    let s = size;
    do font(weight, s); while (ctx.measureText(text).width > max && (s -= 2) > 20);
    return s;
  };
  ctx.globalAlpha = 1;
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = ink;
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';

  let y = story ? 250 : 120;
  fit(o.org, 600, 36, inner);
  ctx.fillText(o.org, x, y);
  y += story ? 110 : 92;
  const head = fit(o.headline, 700, 84, inner);
  ctx.fillText(o.headline, x, y);
  y += Math.max(44, head * 0.62);
  ctx.globalAlpha = 0.8;
  fit(`Kadencja ${o.term}`, 500, 36, inner);
  ctx.fillText(`Kadencja ${o.term}`, x, y);
  ctx.globalAlpha = 1;

  // Numbers: the first one is the hero, the rest stand below in a column.
  const ease = 1 - (1 - Math.min(1, o.t)) ** 3;
  const shown = STATS.filter((s) => o.stats.includes(s.key) && o.data[s.key] !== null)
    .sort((a, b) => o.stats.indexOf(a.key) - o.stats.indexOf(b.key));
  const now = (s: (typeof STATS)[number]) => Math.round((o.data[s.key] ?? 0) * ease);
  const [hero, ...rest] = shown;
  if (hero) {
    const full = o.data[hero.key] ?? 0;
    const size = fit(hero.value(full), 800, story ? 340 : 280, inner);
    y += size * 0.86 + (story ? 60 : 24);
    ctx.fillText(hero.value(now(hero)), x - size * 0.04, y);
    y += 62;
    fit(hero.label(full), 600, 48, inner);
    ctx.fillText(hero.label(full), x, y);
    y += story ? 60 : 34;
  }
  const row = story ? 118 : 92;
  // One column of numbers, one of labels: wide enough for the widest value.
  font(700, 64);
  const col = rest.length ? Math.min(inner * 0.5, Math.max(...rest.map((s) => ctx.measureText(s.value(o.data[s.key] ?? 0)).width)) + 36) : 0;
  for (const s of rest) {
    y += row;
    ctx.globalAlpha = 0.28;
    ctx.fillRect(x, y - row * 0.72, inner, 2);
    ctx.globalAlpha = 1;
    fit(s.value(o.data[s.key] ?? 0), 700, 64, col - 24);
    ctx.fillText(s.value(now(s)), x, y);
    fit(s.label(o.data[s.key] ?? 0), 500, 38, inner - col);
    ctx.fillText(s.label(o.data[s.key] ?? 0), x + col, y);
  }

  // The chamber: a half-circle of seats rising from the bottom edge, in the space that is left.
  const cx = w / 2, bottom = h - (story ? 250 : 64);
  const outer = Math.min(inner / 2, bottom - y - (story ? 110 : 56));
  if (outer < 90) return;
  const rows = outer > 300 ? 5 : outer > 180 ? 4 : 3;
  const step = outer / (rows + 1.6);
  const r = step * 0.33;
  const seats: { a: number; x: number; y: number }[] = [];
  for (let i = 0; i < rows; i++) {
    const radius = outer - r - i * step;
    const n = Math.max(3, Math.floor((Math.PI * radius) / step));
    for (let k = 0; k < n; k++) {
      const a = Math.PI - (Math.PI * k) / (n - 1);
      seats.push({ a, x: cx + Math.cos(a) * radius, y: bottom - r - Math.sin(a) * radius });
    }
  }
  seats.sort((p, q) => q.a - p.a); // taken from left to right, like a chamber on the news
  const share = o.stats.includes('attendance') && o.data.attendance !== null ? o.data.attendance / 100 : 1;
  const taken = Math.round(seats.length * share * ease);
  seats.forEach((s, i) => {
    ctx.globalAlpha = i < taken ? 1 : 0.28;
    ctx.beginPath();
    ctx.arc(s.x, s.y, r, 0, 2 * Math.PI);
    ctx.fill();
  });
  ctx.globalAlpha = 1;
}
