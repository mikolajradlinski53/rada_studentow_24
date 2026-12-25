'use client';

import type { SupabaseClient } from '@supabase/supabase-js';
import { toCsv } from '@/lib/csv';
import { plInputs, plStamp } from '@/lib/dates';
import { isVotingRole } from '@/lib/roles';

// The whole term in one ZIP. Put together in the browser: a server function may
// answer with 4.5 MB at most, and everything here is read with the caller's rights.

const RESULT: Record<string, string> = { passed: 'przyjęto', rejected: 'odrzucono', no_quorum: 'brak kworum', tie: 'remis' };
const RES_STATUS: Record<string, string> = { draft: 'projekt', adopted: 'uchwalona', published: 'opublikowana', revoked: 'uchylona' };
const PROT_STATUS: Record<string, string> = { draft: 'szkic', review: 'w recenzji', approved: 'zatwierdzony', published: 'opublikowany' };
const SITTING: Record<string, string> = {
  draft: 'szkic', scheduled: 'zaplanowane', in_progress: 'trwa', closed: 'zakończone', protocol_pending: 'zakończone', archived: 'zakończone', cancelled: 'odwołane',
};
const PRESENCE: Record<string, string> = { present: 'obecny/a', late: 'spóźniony/a', left_early: 'wyszedł/wyszła wcześniej', absent: 'nieobecny/a', excused: 'usprawiedliwiony/a' };
const PROPOSAL: Record<string, string> = { open: 'zbiera poparcie', submitted: 'u prezydium', on_agenda: 'w porządku obrad', declined: 'odmowa', withdrawn: 'wycofany' };

const fileName = (s: string) => s.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-').replace(/\s+/g, ' ').trim().slice(0, 110).replace(/[. ]+$/, '') || 'bez nazwy';
const day = (iso: string) => plInputs(new Date(iso)).date;

type Page = PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>;
/** The API hands out 1000 rows at a time; a part of a list must never pass for all of it. */
async function every<T>(page: (from: number, to: number) => Page): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await page(from, from + 999);
    if (error) throw new Error(error.message);
    out.push(...((data ?? []) as T[]));
    if ((data?.length ?? 0) < 1000) return out;
  }
}

/** The protocol's small Markdown (see markdown-doc.tsx) as a page that opens in any browser and in Word. */
function protocolHtml(title: string, source: string) {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const inline = (s: string) => esc(s).replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/(^|[^\p{L}\p{N}])_([^_]+)_(?![\p{L}\p{N}])/gu, '$1<em>$2</em>');
  const html = source.replace(/\r\n/g, '\n').split(/\n{2,}/).map((block) => {
    let out = '', list = '', para: string[] = [];
    const flush = () => {
      if (list) out += `<ul>${list}</ul>`;
      if (para.length) out += `<p>${para.join('<br>')}</p>`;
      list = ''; para = [];
    };
    for (const line of block.split('\n')) {
      const h = /^(#{1,3})\s+(.*)$/.exec(line);
      if (h) { flush(); out += `<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`; }
      else if (/^-\s+/.test(line)) { if (para.length) flush(); list += `<li>${inline(line.replace(/^-\s+/, ''))}</li>`; }
      else if (line.trim()) { if (list) flush(); para.push(inline(line.trimEnd())); }
    }
    flush();
    return out;
  }).join('\n');
  return `<!doctype html><html lang="pl"><head><meta charset="utf-8"><title>${esc(title)}</title><style>
body{font:16px/1.6 Georgia,serif;color:#111;max-width:46rem;margin:3rem auto;padding:0 1.5rem}h1{text-align:center;font-size:1.5rem}h2{font-size:1.2rem;margin-top:2rem}h3{font-size:1.05rem}
@page{size:A4;margin:20mm 18mm}@media print{body{margin:0;padding:0}}</style></head><body>${html}</body></html>`;
}

type Resolution = { id: string; signature: string; title: string; status: string; signed_at: string | null; session: { title: string; scheduled_at: string } | null };
type Sitting = {
  id: string; title: string; kind: string; status: string; scheduled_at: string; location: string | null; opened_at: string | null; closed_at: string | null;
};
type Member = { id: string; role: string; profile: { full_name: string | null } | null };
type VoteRow = {
  session_id: string; title: string; question: string | null; vote_type: string; vote_kind: string; result: string | null;
  votes_for: number; votes_against: number; votes_abstain: number; secret_cast_count: number; closed_at: string | null;
};
type ProposalRow = { title: string; body: string; reason: string | null; status: string; answer: string | null; author: { profile: { full_name: string | null } | null } | null };

export async function buildTermArchive(supabase: SupabaseClient, term: { id: string; label: string }, orgName: string,
  onProgress: (done: number, all: number) => void): Promise<{ blob: Blob; name: string }> {
  const { default: PizZip } = await import('pizzip');

  const real = 'id, title, kind, status, scheduled_at, location, opened_at, closed_at';
  const [resolutions, sittings, members, proposals] = await Promise.all([
    every<Resolution>((a, b) => supabase.from('resolutions').select('id, signature, title, status, signed_at, session:sessions(title, scheduled_at)').eq('term_id', term.id).order('number').order('id').range(a, b)),
    every<Sitting>((a, b) => supabase.from('sessions').select(real).eq('term_id', term.id).is('trial_seats', null).order('scheduled_at').order('id').range(a, b)),
    every<Member>((a, b) => supabase.from('mandates').select('id, role, profile:profiles(full_name)').eq('term_id', term.id).eq('is_active', true).order('id').range(a, b)),
    every<ProposalRow>((a, b) => supabase.from('proposals').select('title, body, reason, status, answer, author:mandates!proposals_mandate_id_fkey(profile:profiles(full_name))').eq('term_id', term.id).neq('status', 'draft').order('created_at').order('id').range(a, b)),
  ]);
  const inTerm = 'session:sessions!inner(term_id, trial_seats)';
  const [protocols, attendance, votes] = await Promise.all([
    every<{ session_id: string; body: string | null; status: string }>((a, b) => supabase.from('protocols').select(`session_id, body, status, ${inTerm}`)
      .eq('session.term_id', term.id).is('session.trial_seats', null).order('id').range(a, b)),
    every<{ session_id: string; mandate_id: string; status: string }>((a, b) => supabase.from('attendance').select(`session_id, mandate_id, status, ${inTerm}`)
      .eq('session.term_id', term.id).is('session.trial_seats', null).order('id').range(a, b)),
    every<VoteRow>((a, b) => supabase.from('votes').select(`session_id, title, question, vote_type, vote_kind, result, votes_for, votes_against, votes_abstain, secret_cast_count, closed_at, ${inTerm}`)
      .eq('session.term_id', term.id).is('session.trial_seats', null).eq('status', 'closed').not('results_announced_at', 'is', null).order('closed_at').order('id').range(a, b)),
  ]);

  const zip = new PizZip();
  const used = new Set<string>();
  const put = (folder: string, name: string, ext: string, content: string | ArrayBuffer) => {
    let path = `${folder}${name}.${ext}`;
    for (let n = 2; used.has(path.toLowerCase()); n++) path = `${folder}${name} (${n}).${ext}`;
    used.add(path.toLowerCase());
    zip.file(path, content);
  };
  const csv = (name: string, rows: (string | number | null | undefined)[][]) => put('', name, 'csv', '\ufeff' + toCsv(rows));

  // Three at a time, each tried twice. One missing file stops everything: an archive with a hole is worse than none.
  let next = 0, done = 0;
  onProgress(0, resolutions.length);
  const files = new Map<string, ArrayBuffer>();
  const worker = async () => {
    while (next < resolutions.length) {
      const r = resolutions[next++];
      const get = async () => {
        const res = await fetch(`/api/resolutions/${r.id}/docx`);
        if (!res.ok || !res.headers.get('content-type')?.includes('wordprocessingml')) throw new Error(r.signature);
        return res.arrayBuffer();
      };
      files.set(r.id, await get().catch(get).catch(() => { next = resolutions.length; throw new Error(`docx:${r.signature}`); }));
      onProgress(++done, resolutions.length);
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  for (const r of resolutions) {
    const note = r.status === 'draft' || r.status === 'revoked' ? ` (${RES_STATUS[r.status]})` : '';
    put('Uchwały/', fileName(r.signature + note), 'docx', files.get(r.id)!);
  }

  const sitting = new Map(sittings.map((s) => [s.id, s]));
  for (const p of protocols) {
    const s = sitting.get(p.session_id);
    if (!s || !p.body?.trim()) continue;
    const note = p.status === 'published' || p.status === 'approved' ? '' : ` (${PROT_STATUS[p.status] ?? p.status})`;
    put('Protokoły/', fileName(`${day(s.scheduled_at)} ${s.title}${note}`), 'html', protocolHtml(s.title, p.body));
  }

  csv('Uchwały', [['Sygnatura', 'Tytuł', 'Status', 'Posiedzenie', 'Data posiedzenia', 'Podpisano'],
    ...resolutions.map((r) => [r.signature, r.title, RES_STATUS[r.status] ?? r.status, r.session?.title, r.session && day(r.session.scheduled_at), r.signed_at && plStamp(r.signed_at)])]);
  csv('Posiedzenia', [['Termin', 'Tytuł', 'Rodzaj', 'Status', 'Miejsce', 'Otwarcie', 'Zamknięcie', 'Protokół'],
    ...sittings.map((s) => {
      const p = protocols.find((x) => x.session_id === s.id && x.body?.trim());
      return [plStamp(s.scheduled_at), s.title, s.kind === 'circular' ? 'obiegowe' : 'posiedzenie', SITTING[s.status] ?? s.status, s.location,
        s.opened_at && plStamp(s.opened_at), s.closed_at && plStamp(s.closed_at), p ? PROT_STATUS[p.status] ?? p.status : 'brak'];
    })]);

  const held = sittings.filter((s) => s.kind !== 'circular' && s.opened_at && SITTING[s.status] === 'zakończone');
  const presence = new Map(attendance.map((a) => [`${a.session_id} ${a.mandate_id}`, a.status]));
  const councillors = members.filter((m) => isVotingRole(m.role as never))
    .map((m) => ({ id: m.id, name: m.profile?.full_name ?? '-' })).sort((a, b) => a.name.localeCompare(b.name, 'pl'));
  csv('Obecność', [['Osoba', ...held.map((s) => `${day(s.scheduled_at)} ${s.title}`)],
    ...councillors.map((m) => [m.name, ...held.map((s) => PRESENCE[presence.get(`${s.id} ${m.id}`) ?? 'absent'] ?? 'nieobecny/a')])]);
  csv('Głosowania', [['Zamknięto', 'Posiedzenie', 'Głosowanie', 'Pytanie', 'Tryb', 'Wynik', 'Za', 'Przeciw', 'Wstrzymało się', 'Oddano głosów'],
    ...votes.map((v) => {
      const election = v.vote_kind === 'election';
      return [v.closed_at && plStamp(v.closed_at), sitting.get(v.session_id)?.title, v.title, v.question, v.vote_type === 'secret' ? 'tajne' : 'jawne',
        election ? (v.result === 'no_quorum' ? 'brak kworum' : 'wybory (wynik w protokole)') : RESULT[v.result ?? ''] ?? v.result,
        election ? '' : v.votes_for, election ? '' : v.votes_against, election ? '' : v.votes_abstain, v.secret_cast_count];
    })]);
  if (proposals.length) {
    csv('Projekty radnych', [['Tytuł', 'Autor', 'Status', 'Treść', 'Uzasadnienie', 'Odpowiedź prezydium'],
      ...proposals.map((p) => [p.title, p.author?.profile?.full_name, PROPOSAL[p.status] ?? p.status, p.body, p.reason, p.answer])]);
  }
  const without = held.filter((s) => !protocols.some((p) => p.session_id === s.id && p.body?.trim()));
  put('', 'Czytaj najpierw', 'txt', [
    `${orgName}, kadencja ${term.label}`, `Teczka z ${plStamp(new Date().toISOString())}`, '',
    `Uchwały: ${resolutions.length} (pliki Word)`,
    `Protokoły: ${protocols.filter((p) => p.body?.trim()).length} (otwierają się w przeglądarce i w Wordzie)`,
    'Tabele CSV otwiera Excel: uchwały, posiedzenia, obecność, głosowania.', '',
    'Kto jak głosował jawnie, jest w protokołach. Głosy tajne nie są nigdzie zapisane przy nazwiskach.',
    'Nie ma tu załączników do punktów porządku obrad. Pobierz je na stronach posiedzeń.',
    ...(without.length ? ['', 'Posiedzenia bez protokołu:', ...without.map((s) => `- ${day(s.scheduled_at)} ${s.title}`)] : []),
  ].join('\r\n'));

  return {
    blob: zip.generate({ type: 'blob', compression: 'DEFLATE', mimeType: 'application/zip' }) as Blob,
    name: `${fileName(`Teczka ${orgName} ${term.label}`)}.zip`,
  };
}
