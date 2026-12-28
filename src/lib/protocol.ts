import { format } from 'date-fns';
import { PL_TZ } from '@/lib/dates';
import { pl } from 'date-fns/locale';
import type { AttendanceStatus } from '@/types/database';

export interface ProtocolVote {
  title: string;
  /** Said instead of "Głosowanie": "Poprawka 2". */
  heading?: string;
  voteType: string;
  question?: string | null;
  /** 'opinion' prints as opinia pozytywna / negatywna; deciding = chair's casting vote on a tie. */
  voteKind?: string;
  deciding?: string | null;
  /** Taken on paper, entered by the chair. */
  onPaper?: boolean;
  result: string | null;
  forN: number;
  against: number;
  abstain: number;
  voters?: { for: string[]; against: string[]; abstain: string[] };
  /** Elections: per-candidate counts instead of za/przeciw. */
  election?: { seats: number; cast: number; rule: string; note: string | null; candidates: { name: string; votes: number; elected: boolean }[] };
}

export interface ProtocolItem {
  id: string;
  position: number;
  title: string;
  itemType: string;
  /** The protokolant's notes on the discussion (protocol_notes). */
  notes: string | null;
  /** Who was given the floor while this item was current (from the speaker queue). */
  speakers: string[];
  votes: ProtocolVote[];
  resolutions: { signature: string; title: string }[];
}

export interface ProtocolData {
  orgName: string;
  organShort: string;
  termLabel: string;
  title: string;
  scheduledAt: string;
  location: string | null;
  openedAt: string | null;
  closedAt: string | null;
  chairName: string | null;
  quorum: { total_seats: number; present: number; required: number; has_quorum: boolean } | null;
  attendance: { name: string; status: AttendanceStatus }[];
  items: ProtocolItem[];
  /** Votes outside any agenda item (not formal motions). */
  otherVotes: ProtocolVote[];
  motions: { label: string; requester: string; accepted: boolean; vote?: ProtocolVote }[];
  resolutions: { signature: string; title: string }[];
}

const PRESENT: AttendanceStatus[] = ['present', 'late'];
const RESULT_PL: Record<string, string> = { passed: 'PRZYJĘTO', rejected: 'ODRZUCONO', no_quorum: 'BRAK KWORUM', tie: 'REMIS (oczekuje na głos rozstrzygający)' };

function fmt(iso: string | null, pattern: string): string {
  if (!iso) return '—';
  return format(new Date(iso), pattern, { locale: pl, in: PL_TZ });
}

/** "Za: 2 · Przeciw: 1 · Wstrzymujące się: 1 → PRZYJĘTO" + named lists, or candidates for an election. */
export function voteLines(v: ProtocolVote, heading?: string): string[] {
  const L: string[] = [];
  heading ??= v.heading;
  if (v.election) {
    const e = v.election;
    L.push(`**${heading ?? 'Wybory'}** (tajne, ${e.seats === 1 ? '1 miejsce' : `miejsc: ${e.seats}`}, ${e.rule}), oddano głosów: ${e.cast}`);
    e.candidates.forEach((c) => L.push(`- ${c.name}: ${c.votes}${c.elected ? ' — **wybrany/a**' : ''}`));
    if (e.note) L.push(`_${e.note}_`);
    return L;
  }
  const opinion = v.voteKind === 'opinion';
  const res = (v.result ? (opinion && v.result === 'passed' ? 'OPINIA POZYTYWNA' : opinion && v.result === 'rejected' ? 'OPINIA NEGATYWNA' : RESULT_PL[v.result] ?? v.result) : '-')
    + (v.deciding ? ` (remis rozstrzygnięty głosem przewodniczącego: ${v.deciding === 'for' ? 'za' : 'przeciw'})` : '');
  const kind = v.voteType === 'secret' ? 'tajne' : 'jawne';
  L.push(`**${heading ?? (opinion ? 'Opiniowanie' : 'Głosowanie')}** (${kind}${v.onPaper ? ', na kartkach' : ''})${v.question ? `: _${v.question}_` : ''}`);
  L.push(`${opinion ? 'Pozytywnie' : 'Za'}: ${v.forN} · ${opinion ? 'Negatywnie' : 'Przeciw'}: ${v.against} · Wstrzymujące się: ${v.abstain} → **${res}**`);
  if (v.voteType === 'open' && v.voters) {
    if (v.voters.for.length) L.push(`- ${opinion ? 'Pozytywnie' : 'Za'}: ${v.voters.for.join(', ')}`);
    if (v.voters.against.length) L.push(`- ${opinion ? 'Negatywnie' : 'Przeciw'}: ${v.voters.against.join(', ')}`);
    if (v.voters.abstain.length) L.push(`- Wstrzymujące się: ${v.voters.abstain.join(', ')}`);
  }
  return L;
}

/**
 * The protocol (Markdown) from the sitting's hard data - attendance, quorum,
 * per agenda item: who spoke, the protokolant's notes, votes and adopted
 * resolutions; formal motions; closing. Notes are kept per agenda item, so
 * composing the protocol again never loses them.
 */
export function buildProtocolMarkdown(d: ProtocolData): string {
  const L: string[] = [];

  L.push(`# Protokół`);
  L.push(`## ${d.title}`);
  L.push('');
  L.push(`**Organ:** ${d.orgName} — ${d.organShort}  `);
  L.push(`**Kadencja:** ${d.termLabel}  `);
  L.push(`**Termin:** ${fmt(d.scheduledAt, 'EEEE, d MMMM yyyy, HH:mm')}  `);
  if (d.location) L.push(`**Miejsce:** ${d.location}  `);
  if (d.chairName) L.push(`**Prowadzący:** ${d.chairName}  `);
  L.push(`**Otwarcie:** ${fmt(d.openedAt, 'HH:mm')} · **Zamknięcie:** ${fmt(d.closedAt, 'HH:mm')}`);
  L.push('');

  L.push(`## 1. Otwarcie i stwierdzenie kworum`);
  L.push(`Posiedzenie otwarto o godz. ${fmt(d.openedAt, 'HH:mm')}${d.chairName ? `; obrady prowadził(a) ${d.chairName}` : ''}.`);
  if (d.quorum) {
    L.push(
      `Obecnych: **${d.quorum.present}** z ${d.quorum.total_seats} (wymagane kworum: ${d.quorum.required}). ` +
      `Kworum **${d.quorum.has_quorum ? 'jest' : 'nie jest'}** spełnione.`
    );
  }
  L.push('');

  const present = d.attendance.filter((a) => PRESENT.includes(a.status)).map((a) => a.name).sort((a, b) => a.localeCompare(b, 'pl'));
  const absent = d.attendance.filter((a) => !PRESENT.includes(a.status)).map((a) => a.name).sort((a, b) => a.localeCompare(b, 'pl'));
  L.push(`## 2. Lista obecności`);
  L.push(`**Obecni (${present.length}):**`);
  L.push(present.length ? present.map((n) => `- ${n}`).join('\n') : '_brak_');
  L.push('');
  L.push(`**Nieobecni (${absent.length}):**`);
  L.push(absent.length ? absent.map((n) => `- ${n}`).join('\n') : '_brak_');
  L.push('');

  L.push(`## 3. Przebieg obrad`);
  if (!d.items.length) L.push('_Porządek obrad nie został ustalony._');
  d.items.forEach((item, idx) => {
    L.push('');
    L.push(`### ${idx + 1}. ${item.title}`);
    if (item.speakers.length) L.push(`**Głos zabrali:** ${item.speakers.join(', ')}`);
    L.push(item.notes?.trim() ? item.notes.trim() : `_[przebieg do uzupełnienia przez protokolanta]_`);
    item.votes.forEach((v) => { L.push(''); L.push(...voteLines(v)); });
    item.resolutions.forEach((r) => { L.push(''); L.push(`**Podjęto:** ${r.signature} w sprawie ${r.title}`); });
  });
  if (d.otherVotes.length) {
    L.push('');
    L.push(`### Pozostałe głosowania`);
    d.otherVotes.forEach((v) => { L.push(''); L.push(...voteLines(v, v.title)); });
  }
  L.push('');

  let n = 4;
  if (d.motions.length) {
    L.push(`## ${n++}. Wnioski formalne`);
    d.motions.forEach((m) => {
      const how = m.vote ? ` w głosowaniu (za ${m.vote.forN}, przeciw ${m.vote.against}, wstrz. ${m.vote.abstain})` : '';
      L.push(`- ${m.label} — zgł. ${m.requester} — **${m.accepted ? 'przyjęty' : 'odrzucony'}**${how}`);
    });
    L.push('');
  }

  if (d.resolutions.length) {
    L.push(`## ${n++}. Podjęte uchwały`);
    d.resolutions.forEach((r) => L.push(`- ${r.signature} w sprawie ${r.title}`));
    L.push('');
  }

  L.push(`## ${n}. Zamknięcie posiedzenia`);
  L.push(`Wobec wyczerpania porządku obrad posiedzenie zamknięto o godz. ${fmt(d.closedAt, 'HH:mm')}.`);

  return L.join('\n');
}
