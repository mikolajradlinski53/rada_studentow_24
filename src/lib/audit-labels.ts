// Audit log wording shared by the KR log page and its CSV export.

export const ACTION_LABELS: Record<string, string> = {
  'session.opened': 'Otwarto posiedzenie',
  'session.closed': 'Zamknięto posiedzenie',
  'session.changed': 'Zmieniono posiedzenie',
  'session.cancelled': 'Odwołano posiedzenie',
  'session.restored': 'Przywrócono odwołane posiedzenie',
  'session.trial_deleted': 'Usunięto posiedzenie próbne',
  'vote.opened': 'Otwarto głosowanie',
  'vote.paper': 'Wpisano wynik głosowania z kartek',
  'vote.planned': 'Zaplanowano głosowanie',
  'vote.cancelled': 'Odwołano zaplanowane głosowanie',
  'vote.closed': 'Zamknięto głosowanie',
  'vote.decided': 'Głos rozstrzygający przewodniczącego',
  'vote.announced': 'Komisja Skrutacyjna ogłosiła wyniki',
  'session.scrutineer_added': 'Dopisano do Komisji Skrutacyjnej',
  'session.scrutineer_removed': 'Usunięto z Komisji Skrutacyjnej',
  'session.scrutineer_link': 'Wydano link wejścia dla komisji',
  'agenda.approved': 'KR zaakceptowała punkt porządku obrad',
  'agenda.rejected': 'KR odrzuciła punkt porządku obrad',
  'ballot.cast': 'Oddano głos',
  'attendance.checked_in': 'Potwierdzono obecność',
  'member.password_issued': 'Wydano hasło tymczasowe',
  'member.mfa_reset': 'Zresetowano logowanie dwuetapowe',
  'member.mfa_backup_used': 'Zalogowano się kodem zapasowym',
  'term.started': 'Rozpoczęto nową kadencję',
  'org.organ_updated': 'Zmieniono dane organu',
  'org.created': 'Założono organizację',
  'petition.published': 'Opublikowano petycję',
  'petition.answered': 'Odpowiedziano na petycję',
  'petition.rejected': 'Odrzucono petycję',
  'proposal.submitted': 'Wysłano projekt uchwały do prezydium',
  'proposal.on_agenda': 'Dodano projekt radnego do porządku obrad',
  'proposal.declined': 'Odmówiono wprowadzenia projektu do obrad',
  'amendment.skipped': 'Pominięto poprawkę',
  'protocol.generated': 'Wygenerowano protokół',
  'resolution.created': 'Utworzono uchwałę',
  'resolution.signed': 'Podpisano uchwałę',
  'resolution.published': 'Opublikowano uchwałę',
  'resolution.edited': 'Zmieniono uchwałę',
  'resolution.status': 'Zmieniono status uchwały',
};

const RES_STATUS: Record<string, string> = {
  draft: 'projekt', adopted: 'uchwalona', published: 'opublikowana', revoked: 'uchylona',
};

/** Short detail after the action label, e.g. "Uchwała 3/… · treść, tytuł" or "projekt → opublikowana". */
export function auditHint(meta: Record<string, unknown> | null | undefined): string | null {
  const m = meta ?? {};
  const parts: string[] = [];
  if (typeof m.signature === 'string') parts.push(m.signature);
  if (Array.isArray(m.fields) && m.fields.length) parts.push((m.fields as string[]).join(', '));
  if (typeof m.from === 'string' && typeof m.to === 'string') parts.push(`${RES_STATUS[m.from] ?? m.from} → ${RES_STATUS[m.to] ?? m.to}`);
  if (typeof m.vote_type === 'string') parts.push(m.vote_type === 'secret' ? 'tajne' : 'jawne');
  if (typeof m.item === 'string') parts.push(m.item);
  if (typeof m.before === 'string' && typeof m.term === 'string') parts.push(`${m.before} → ${m.term}`);
  if (typeof m.portal === 'string') parts.push(`publiczna strona: ${m.portal}`);
  if (typeof m.email === 'string') parts.push(m.email);
  if (typeof m.note === 'string') parts.push(m.note);
  return parts.length ? parts.join(' · ') : null;
}
