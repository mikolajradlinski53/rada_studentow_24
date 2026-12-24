import { createHmac, randomBytes } from 'node:crypto';
import { expect, type Browser, type Page } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';

export const PHONE = { width: 390, height: 844 };
export const DESKTOP = { width: 1280, height: 900 };
export const BEAMER = { width: 1920, height: 1080 };

export type Account = { id: string; mandateId: string; email: string; password: string; name: string };
export type Council = { organId: string; termId: string; chair: Account; kr: Account | null; councillors: Account[] };

export const database = () => createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
  auth: { persistSession: false, autoRefreshToken: false },
});

/** Confirms the app's questions; error alerts, crashes and CSP blocks land in `problems`. */
export function watch(page: Page, who: string, problems: string[]) {
  page.on('dialog', (d) => {
    if (d.type() === 'alert') problems.push(`${who}: komunikat „${d.message()}”`);
    void d.accept();
  });
  page.on('pageerror', (e) => problems.push(`${who}: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && m.text().includes('Content Security Policy')) problems.push(`${who}: ${m.text()}`);
  });
}

export async function openDevice(browser: Browser, who: string, problems: string[], viewport = PHONE) {
  const context = await browser.newContext({ viewport });
  // No outside traffic: the player only has to be allowed and embedded.
  await context.route('https://www.youtube.com/**', (r) => r.fulfill({ contentType: 'text/html', body: '<p>film</p>' }));
  const page = await context.newPage();
  watch(page, who, problems);
  return page;
}

/** `path`: a page behind the sign-in, which should lead back to it. */
export async function signIn(page: Page, a: Account, path = '/login') {
  await page.goto(path);
  const submit = page.getByRole('button', { name: 'Zaloguj się' });
  await expect(async () => { // typing before hydration is lost
    await page.locator('#email').fill('');
    await page.locator('#email').fill(a.email);
    await page.locator('#password').fill('');
    await page.locator('#password').fill(a.password);
    await expect(submit).toBeEnabled({ timeout: 1000 });
  }).toPass();
  await submit.click();
}

/** The build has the database address baked in: check what the app really talks to. */
export async function assertLocalApp(baseURL: string) {
  const csp = (await fetch(`${baseURL}/login`)).headers.get('content-security-policy') ?? '';
  const connect = csp.split(';').find((d) => d.trim().startsWith('connect-src')) ?? '';
  if (!connect.includes(process.env.NEXT_PUBLIC_SUPABASE_URL!) || connect.includes('supabase.co')) {
    throw new Error('Aplikacja nie jest zbudowana z lokalną bazą. Przerywam, żeby nie dotknąć produkcji.');
  }
}

/** A made-up organisation: a seat per councillor, a chair without a vote, one KR member unless `kr` is false. */
export async function createCouncil({ slug, short, names, kr = true }: { slug: string; short: string; names: string[]; kr?: boolean }): Promise<Council> {
  const db = database();
  const insert = async (table: string, row: Record<string, unknown>) => {
    const { data, error } = await db.from(table).insert(row).select('id').single();
    if (error) throw new Error(`${table}: ${error.message}`);
    return data.id as string;
  };
  const orgId = await insert('organizations', { name: 'Rada Próbna', slug, enabled_modules: ['sessions', 'resolutions', 'audit'] });
  const organId = await insert('organs', { org_id: orgId, name: 'Rada Próbna', short_name: short, total_seats: names.length });
  const termId = await insert('terms', { organ_id: organId, label: '2026-2027', starts_at: '2026-10-01', ends_at: '2027-09-30', is_active: true });

  const person = async (name: string, login: string, role: string): Promise<Account> => {
    const email = `${slug}-${login}@example.test`;
    const password = randomBytes(12).toString('base64url');
    const { data, error } = await db.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name: name } });
    if (error) throw new Error(`${login}: ${error.message}`);
    const mandateId = await insert('mandates', { term_id: termId, profile_id: data.user.id, role });
    return { id: data.user.id, mandateId, email, password, name };
  };
  return {
    organId, termId,
    chair: await person('Olga Przewodnicząca', 'przewodniczaca', 'chair'),
    kr: kr ? await person('Robert Rewizyjny', 'rewizja', 'auditor') : null,
    councillors: await Promise.all(names.map((n, i) => person(n, `radny${i + 1}`, 'member'))),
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
