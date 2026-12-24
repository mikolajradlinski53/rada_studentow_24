import { test, expect } from '@playwright/test';
import { assertLocalApp, createCouncil, database, openDevice, signIn, totp } from './setup';

// The phone with the codes is lost: the backup code lets its owner back in, once.
const SLUG = 'kod';

test('zgubiony telefon i kod zapasowy', async ({ browser, baseURL }) => {
  await assertLocalApp(baseURL!);
  const problems: string[] = [];
  const council = await createCouncil({ slug: SLUG, short: 'RK', names: ['Ala Pierwsza'] });
  const kr = council.kr!;
  const [ala] = council.councillors;
  const db = database();
  const device = (who: string) => openDevice(browser, who, problems);
  const backupCode = (page: Awaited<ReturnType<typeof device>>) => page.getByRole('group', { name: 'Kod zapasowy' }).innerText();
  let first = '';

  const lost = await device('KR, zgubiony telefon');
  await test.step('Włączenie 2FA pokazuje kod zapasowy', async () => {
    await signIn(lost, kr);
    await lost.waitForURL('**/weryfikacja');
    await lost.getByRole('button', { name: 'Włącz logowanie dwuetapowe' }).click();
    await lost.locator('#mfa-code').fill(totp(await lost.locator('p.font-mono').innerText()));
    first = await backupCode(lost);
    expect(first).toMatch(/^([2-9A-Z]{4}-){3}[2-9A-Z]{4}$/);
    await lost.screenshot({ path: test.info().outputPath('01-kod.png') });
    await lost.getByRole('button', { name: 'Kod zapisany, dalej' }).click();
    await lost.waitForURL(`**/${SLUG}/sessions`);
  });

  const fresh = await device('KR, nowy telefon');
  await test.step('Zły kod nie wpuszcza, dobry odłącza stary telefon', async () => {
    await signIn(fresh, kr);
    await fresh.waitForURL('**/weryfikacja');
    await fresh.getByRole('button', { name: 'Użyj kodu zapasowego' }).click();
    const submit = fresh.getByRole('button', { name: 'Zaloguj się kodem zapasowym' });
    await fresh.locator('#mfa-backup').fill('AAAA-BBBB-CCCC-DDDD');
    await submit.click();
    await expect(fresh.getByText('Kod zapasowy jest nieprawidłowy.')).toBeVisible();
    await fresh.screenshot({ path: test.info().outputPath('02-zly-kod.png') });
    await fresh.locator('#mfa-backup').fill(first.toLowerCase());
    await submit.click();
    // KR must have 2FA: nothing opens until the new phone is connected.
    await expect(fresh.getByRole('heading', { name: 'Włącz logowanie dwuetapowe' })).toBeVisible();
    await fresh.goto(`/${SLUG}/sessions`);
    await fresh.waitForURL('**/weryfikacja');
    await fresh.getByRole('button', { name: 'Włącz logowanie dwuetapowe' }).click();
    await fresh.locator('#mfa-code').fill(totp(await fresh.locator('p.font-mono').innerText()));
    expect(await backupCode(fresh)).not.toBe(first);
    await fresh.getByRole('button', { name: 'Kod zapisany, dalej' }).click();
    await fresh.waitForURL(`**/${SLUG}/sessions`);
  });

  await test.step('Zużyty kod nie działa, a w rejestrze jest jeden wpis', async () => {
    const thief = await device('ktoś ze starym kodem');
    await signIn(thief, kr);
    await thief.waitForURL('**/weryfikacja');
    await thief.getByRole('button', { name: 'Użyj kodu zapasowego' }).click();
    await thief.locator('#mfa-backup').fill(first);
    await thief.getByRole('button', { name: 'Zaloguj się kodem zapasowym' }).click();
    await expect(thief.getByText('Kod zapasowy jest nieprawidłowy.')).toBeVisible();
    const { count } = await db.from('audit_log').select('id', { count: 'exact', head: true }).eq('action', 'member.mfa_backup_used').eq('actor_id', kr.id);
    expect(count).toBe(1);
  });

  await test.step('Radna włącza 2FA w profilu, wymienia kod, a reset kasuje wszystko', async () => {
    const page = await device('Ala');
    await signIn(page, ala);
    await page.waitForURL(`**/${SLUG}/sessions`);
    await page.goto(`/${SLUG}/profile`);
    await page.getByRole('button', { name: 'Włącz logowanie dwuetapowe' }).click();
    await page.locator('#mfa-code').fill(totp(await page.locator('p.font-mono').innerText()));
    const old = await backupCode(page);
    await page.getByRole('button', { name: 'Kod zapisany, dalej' }).click();
    await page.getByRole('button', { name: 'Utwórz nowy kod zapasowy' }).click();
    expect(await backupCode(page)).not.toBe(old);
    await page.screenshot({ path: test.info().outputPath('03-profil.png'), fullPage: true });

    // What a superadmin's reset does.
    const { data } = await db.auth.admin.mfa.listFactors({ userId: ala.id });
    for (const f of data!.factors) expect((await db.auth.admin.mfa.deleteFactor({ id: f.id, userId: ala.id })).error).toBeNull();
    const again = await device('Ala po resecie');
    await signIn(again, ala);
    await again.waitForURL(`**/${SLUG}/sessions`);
    await again.goto(`/${SLUG}/profile`);
    await expect(again.getByRole('button', { name: 'Włącz logowanie dwuetapowe' })).toBeVisible();
  });

  expect(problems).toEqual([]);
});
