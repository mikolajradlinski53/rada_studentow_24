'use client';

import { useEffect, useRef, useState } from 'react';
import { clsx } from 'clsx';
import { Download, RotateCcw, Share2 } from 'lucide-react';
import { downloadBlob } from '@/lib/download';
import { drawSummary, MAX_STATS, SIZE, STATS, type CardFormat, type StatKey, type TermSummary } from '@/lib/summary-card';

const DURATION = 1400;

export function SummaryCard({ data, orgName, term, accent }: { data: TermSummary; orgName: string; term: string; accent: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const options = STATS.filter((s) => (data[s.key] ?? 0) > 0);
  const [stats, setStats] = useState<StatKey[]>(() => options.slice(0, MAX_STATS).map((s) => s.key));
  const [format, setFormat] = useState<CardFormat>('post');
  const [headline, setHeadline] = useState('Rok w radzie');
  const [run, setRun] = useState(0); // the animation plays on entry and on demand, not at every letter
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const playedRun = useRef(-1);

  useEffect(() => {
    const ctx = canvas.current?.getContext('2d');
    if (!ctx) return;
    const font = getComputedStyle(document.body).fontFamily;
    const draw = (t: number) => drawSummary(ctx, { format, accent, font, org: orgName, term, headline: headline.trim() || 'Rok w radzie', data, stats, t });
    let frame = 0, live = true;
    const play = playedRun.current !== run && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    // The canvas doesn't wait for a web font by itself.
    void Promise.all([500, 600, 700, 800].map((w) => document.fonts.load(`${w} 48px ${font}`))).catch(() => {}).then(() => {
      if (!live) return;
      playedRun.current = run;
      if (!play) { draw(1); return; }
      const start = performance.now();
      const tick = (now: number) => {
        const t = Math.min(1, Math.max(0, now - start) / DURATION);
        draw(t);
        if (t < 1) frame = requestAnimationFrame(tick);
      };
      frame = requestAnimationFrame(tick);
    });
    return () => { live = false; cancelAnimationFrame(frame); };
  }, [format, accent, orgName, term, headline, data, stats, run]);

  /** A fresh, finished drawing: the one on screen may still be counting. */
  const file = async () => {
    const el = document.createElement('canvas');
    el.width = SIZE[format].w;
    el.height = SIZE[format].h;
    const font = getComputedStyle(document.body).fontFamily;
    drawSummary(el.getContext('2d')!, { format, accent, font, org: orgName, term, headline: headline.trim() || 'Rok w radzie', data, stats, t: 1 });
    const blob = await new Promise<Blob | null>((ok) => el.toBlob(ok, 'image/png'));
    if (!blob) throw new Error('no image');
    return new File([blob], `kadencja-${term.replace(/[^\p{L}\p{N}-]+/gu, '-')}-${format === 'post' ? 'post' : 'relacja'}.png`, { type: 'image/png' });
  };
  const save = async (share: boolean) => {
    setBusy(true);
    setError(false);
    try {
      const f = await file();
      if (share && navigator.canShare?.({ files: [f] })) await navigator.share({ files: [f] });
      else downloadBlob(f, f.name);
    } catch (e) {
      if ((e as DOMException)?.name !== 'AbortError') setError(true);
    }
    setBusy(false);
  };

  const toggle = (k: StatKey) => setStats((cur) => (cur.includes(k) ? (cur.length > 1 ? cur.filter((x) => x !== k) : cur) : [...cur.slice(0, MAX_STATS - 1), k]));
  const alt = `${orgName}, kadencja ${term}: ${stats.map((k) => { const s = STATS.find((x) => x.key === k)!; const n = data[k] ?? 0; return `${s.value(n)} ${s.label(n)}`; }).join(', ')}`;
  const button = 'press flex h-12 items-center justify-center gap-2 rounded-xl px-4 text-[15px] disabled:opacity-50';

  return (
    <div className="mt-6 grid gap-6 md:grid-cols-[minmax(0,22rem)_1fr] md:items-start">
      <canvas ref={canvas} role="img" aria-label={alt} width={SIZE[format].w} height={SIZE[format].h}
        className={clsx('mx-auto h-auto w-full rounded-2xl', format === 'story' ? 'max-w-[17rem]' : 'max-w-[22rem]')} />
      <div className="space-y-5">
        <div role="radiogroup" aria-label="Format" className="grid grid-cols-2 rounded-xl bg-zinc-900 p-1 ring-1 ring-zinc-800">
          {([['post', 'Post'], ['story', 'Relacja']] as const).map(([k, l]) => (
            <button key={k} role="radio" aria-checked={format === k} onClick={() => setFormat(k)}
              className={clsx('press h-10 rounded-lg text-[14px] font-medium', format === k ? 'bg-zinc-700/80 text-zinc-50 shadow-sm' : 'text-zinc-400 hover:text-zinc-200')}>{l}</button>
          ))}
        </div>
        <div>
          <label htmlFor="s-head" className="mb-1.5 block px-1 text-[13px] font-medium text-zinc-400">Napis</label>
          <input id="s-head" value={headline} maxLength={40} onChange={(e) => setHeadline(e.target.value)}
            className="h-12 w-full rounded-xl border border-zinc-700 bg-zinc-800/80 px-4 text-[16px] text-zinc-100 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/30" />
        </div>
        <div>
          <p className="mb-2 px-1 text-[13px] font-medium text-zinc-400">Liczby (najwyżej {MAX_STATS}, pierwsza jest największa)</p>
          <div className="flex flex-wrap gap-1.5">
            {options.map((s) => {
              const at = stats.indexOf(s.key);
              return (
                <button key={s.key} aria-pressed={at >= 0} onClick={() => toggle(s.key)}
                  className={clsx('press h-9 rounded-full px-3.5 text-[13px] font-medium', at >= 0 ? 'bg-indigo-600 text-white' : 'bg-zinc-800 text-zinc-400 hover:text-zinc-200')}>
                  {s.name}: {s.value(data[s.key] ?? 0)}
                </button>
              );
            })}
          </div>
        </div>
        <div className="grid grid-cols-2 gap-2.5">
          <button onClick={() => save(true)} disabled={busy} className={clsx(button, 'bg-indigo-600 font-semibold text-white hover:bg-indigo-500')}><Share2 className="h-4 w-4" /> Udostępnij</button>
          <button onClick={() => save(false)} disabled={busy} className={clsx(button, 'border border-zinc-700 font-medium text-zinc-200 hover:border-zinc-500')}><Download className="h-4 w-4" /> Pobierz</button>
        </div>
        <button onClick={() => setRun((n) => n + 1)} className="press inline-flex h-9 items-center gap-1.5 rounded-xl text-[13px] font-medium text-indigo-300">
          <RotateCcw className="h-3.5 w-3.5" /> Odtwórz animację
        </button>
        {error && <p role="alert" className="text-sm text-red-400">Nie udało się przygotować grafiki. Spróbuj ponownie.</p>}
      </div>
    </div>
  );
}
