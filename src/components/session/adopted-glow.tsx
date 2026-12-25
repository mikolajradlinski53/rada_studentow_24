'use client';

import { useState } from 'react';
import type { Vote } from '@/types/database';

const FRESH_MS = 30_000;

/** A short green light when something has just been adopted. Not on a later visit. The parent is `relative`. */
export function AdoptedGlow({ vote }: { vote: Pick<Vote, 'id' | 'result' | 'results_announced_at'> }) {
  const [openedAt] = useState(() => Date.now());
  const at = vote.results_announced_at ? new Date(vote.results_announced_at).getTime() : 0;
  if (vote.result !== 'passed' || at < openedAt - FRESH_MS) return null;
  return <span key={vote.id} aria-hidden className="glow pointer-events-none absolute inset-0 rounded-[inherit]" />;
}
