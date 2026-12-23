import { createHmac, randomBytes } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';

export const SLUG = 'proba';
export const COUNCILLORS = ['Ala Pierwsza', 'Bartek Drugi', 'Celina Trzecia', 'Darek Czwarty', 'Ewa Piąta'];
export type Account = { email: string; password: string; name: string };
export type Council = { chair: Account; kr: Account; councillors: Account[] };

/** The build has the database address baked in: check what the app really talks to. */
export async function assertLocalApp(baseURL: string) {
  const csp = (await fetch(`${baseURL}/login`)).headers.get('content-security-policy') ?? '';
  const connect = csp.split(';').find((d) => d.trim().startsWith('connect-src')) ?? '';
  if (!connect.includes(process.env.NEXT_PUBLIC_SUPABASE_URL!) || connect.includes('supabase.co')) {
    throw new Error('Aplikacja nie jest zbudowana z lokalną bazą. Przerywam, żeby nie dotknąć produkcji.');
  }
}

/** A made-up organisation: 5 seats (quorum 3), a chair without a vote and one KR member. */
export async function createCouncil(): Promise<Council> {
  const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const insert = async (table: string, row: Record<string, unknown>) => {
    const { data, error } = await db.from(table).insert(row).select('id').single();
    if (error) throw new Error(`${table}: ${error.message}`);
    return data.id as string;
  };
  const orgId = await insert('organizations', { name: 'Rada Próbna', slug: SLUG, enabled_modules: ['sessions', 'resolutions', 'audit'] });
  const organId = await insert('organs', { org_id: orgId, name: 'Rada Próbna', short_name: 'RP', total_seats: COUNCILLORS.length });
  const termId = await insert('terms', { organ_id: organId, label: '2026-2027', starts_at: '2026-10-01', ends_at: '2027-09-30', is_active: true });

  const person = async (name: string, login: string, role: string): Promise<Account> => {
    const account = { email: `${login}@example.test`, password: randomBytes(12).toString('base64url'), name };
    const { data, error } = await db.auth.admin.createUser({
      email: account.email, password: account.password, email_confirm: true, user_metadata: { full_name: name },
    });
    if (error) throw new Error(`${login}: ${error.message}`);
    await insert('mandates', { term_id: termId, profile_id: data.user.id, role });
    return account;
  };
  return {
    chair: await person('Olga Przewodnicząca', 'przewodniczaca', 'chair'),
    kr: await person('Robert Rewizyjny', 'rewizja', 'auditor'),
    councillors: await Promise.all(COUNCILLORS.map((n, i) => person(n, `radny${i + 1}`, 'member'))),
  };
}

/** The 6 digits an authenticator app would show now (RFC 6238). */
export function totp(secret: string, at = Date.now()) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bits = [...secret.replace(/[\s=]/g, '').toUpperCase()].map((c) => alphabet.indexOf(c).toString(2).padStart(5, '0')).join('');
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const hash = createHmac('sha1', key).update(counter).digest();
  const offset = hash[hash.length - 1] & 15;
  return String((hash.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}
