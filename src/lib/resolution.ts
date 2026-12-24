import type { ResolutionStatus } from '@/types/database';
/** Builds an uchwała signature from the organ's prefix + pattern. */
export function buildSignature(
  prefix: string,
  pattern: string,
  numberN: number,
  kadencja: string,
  organShort: string
): string {
  const filled = pattern
    .replaceAll('{nr}', String(numberN))
    .replaceAll('{kadencja}', kadencja)
    .replaceAll('{organ}', organShort);
  return `${prefix} ${filled}`.trim();
}

/** Default body skeleton for a new resolution. */
export const RESOLUTION_BODY_TEMPLATE =
  `§ 1\n\n[treść uchwały do uzupełnienia]\n\n§ 2\n\nUchwała wchodzi w życie z dniem podjęcia.`;

/** Body for a new resolution: the draft text members voted on, when there is one. */
export function resolutionBody(draft: string | null | undefined): string {
  const text = draft?.trim();
  return text ? `§ 1\n\n${text}\n\n§ 2\n\nUchwała wchodzi w życie z dniem podjęcia.` : RESOLUTION_BODY_TEMPLATE;
}

/**
 * The subject of a resolution ("budżetu na rok 2027") from a vote / agenda title
 * like "Głosowanie: Uchwała w sprawie budżetu na rok 2027". The document prints
 * "w sprawie …" itself. Mirrors resolution_subject() in the DB (migration 045).
 */
export function titleFromVote(voteTitle: string): string {
  return voteTitle.trim()
    .replace(/^(Głosowanie|Opinia)\s*:\s*/i, '')
    .replace(/^(projekt\s+)?(uchwał[ay]|opini[ai])(\s+nr\s+\S+)?\s+/i, '')
    .replace(/^w\s+sprawie\s+/i, '')
    .trim();
}

export const RESOLUTION_STATUS: Record<ResolutionStatus, { label: string; tone: string }> = {
  draft: { label: 'Szkic', tone: 'bg-zinc-800 text-zinc-400' },
  adopted: { label: 'Uchwalona', tone: 'bg-emerald-900/50 text-emerald-300' },
  published: { label: 'Opublikowana', tone: 'bg-sky-900/40 text-sky-300' },
  revoked: { label: 'Uchylona', tone: 'bg-red-900/40 text-red-300' },
};
