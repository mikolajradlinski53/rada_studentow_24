import type { ElectionRule } from '@/types/database';

type Row = { id: string; name: string; votes: number };

/**
 * Who won. `plurality`: most votes; `absolute`: also more than half of the
 * ballots cast. Candidates level on the last seat are not elected by their
 * place on the list: nobody takes it and it goes to another round. Without a
 * quorum (`quorum` false) nobody is elected and the whole election is repeated.
 */
export function electionOutcome(rows: Row[], seats: number, cast: number, rule: ElectionRule = 'plurality', quorum = true) {
  const ranked = [...rows].sort((a, b) => b.votes - a.votes);
  if (!quorum) return { ranked, electedIds: new Set<string>(), tied: [] as Row[], left: seats, next: rows, quorum };
  const fit = ranked.filter((r) => r.votes > 0 && (rule === 'plurality' || r.votes * 2 > cast));
  const firstOut = fit[seats]?.votes ?? -1;
  const elected = fit.slice(0, seats).filter((r) => r.votes > firstOut);
  const tied = fit.length > seats ? fit.filter((r) => r.votes === firstOut && !elected.includes(r)) : [];
  const left = seats - elected.length;

  // Next round: those level on the last seat, otherwise twice as many as free seats.
  const rest = ranked.filter((r) => !elected.includes(r));
  const cutoff = tied.length > left ? 0 : rest[Math.min(left * 2, rest.length) - 1]?.votes ?? 0;
  const next = left === 0 ? [] : tied.length > left ? tied : rest.filter((r) => r.votes >= cutoff);
  return { ranked, electedIds: new Set(elected.map((r) => r.id)), tied, left, next, quorum };
}

export const electionRuleLabel = (rule: ElectionRule | null | undefined) =>
  rule === 'absolute' ? 'wymagana ponad połowa oddanych głosów' : 'wygrywa najwięcej głosów';

/** Why seats stay empty, in one sentence; null when all are filled. */
export function electionNote(o: ReturnType<typeof electionOutcome>, rule: ElectionRule | null | undefined): string | null {
  if (!o.quorum) return 'Brak kworum: wybory są nieważne, nikt nie został wybrany.';
  if (!o.left) return null;
  if (o.tied.length > o.left) return `Remis o ${o.left === 1 ? 'ostatnie miejsce' : `ostatnie miejsca (${o.left})`}: ${o.tied.map((r) => r.name).join(', ')}.`;
  const seats = o.electedIds.size ? `Nieobsadzone miejsca: ${o.left}.` : 'Nikt nie został wybrany.';
  return rule === 'absolute' ? `${seats} Wymagana była ponad połowa oddanych głosów.` : seats;
}
