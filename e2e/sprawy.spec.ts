import { createECDH, randomBytes } from 'node:crypto';
import { test, expect } from '@playwright/test';
import { DESKTOP, assertLocalApp, createCouncil, database, openDevice, signIn } from './setup';

// From a resolution to "done": the chair assigns, the councillor reports, the next sitting shows it.
const SLUG = 'sprawy';
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Europe/Warsaw' });

test('sprawa od uchwały do załatwienia', async ({ browser, baseURL }) => {
  await assertLocalApp(baseURL!);
  const problems: string[] = [];
  const council = await createCouncil({ slug: SLUG, short: 'RS', names: ['Ala Pierwsza', 'Bartek Drugi'], kr: false });
  const [ala, bartek] = council.councillors;
  const db = database();
  const add = async (table: string, row: Record<string, unknown>) => {
    const { data, error } = await db.from(table).insert(row).select('id').single();
    if (error) throw new Error(`${table}: ${error.message}`);
    return data.id as string;
  };
  const sitting = { organ_id: council.organId, term_id: council.termId };
  const past = await add('sessions', { ...sitting, title: 'Poprzednie', status: 'closed', scheduled_at: new Date(Date.now() - 7 * 86_400_000).toISOString() });
  const next = await add('sessions', { ...sitting, title: 'Następne', status: 'scheduled', scheduled_at: new Date(Date.now() + 7 * 86_400_000).toISOString() });
  const resolution = await add('resolutions', { session_id: past, term_id: council.termId, number: 1, signature: '1/2026-2027/RS', title: 'Budżet', status: 'adopted' });

  const chair = await openDevice(browser, 'przewodnicząca', problems, DESKTOP);
  const alaPhone = await openDevice(browser, 'Ala', problems);
  const bartekPhone = await openDevice(browser, 'Bartek', problems);
  await Promise.all(([[chair, council.chair], [alaPhone, ala], [bartekPhone, bartek]] as const)
    .map(async ([page, account]) => { await signIn(page, account); await page.waitForURL(`**/${SLUG}/sessions`); }));

  await test.step('Przewodnicząca dodaje sprawę na stronie uchwały', async () => {
    await chair.goto(`/${SLUG}/resolutions/${resolution}`);
    await chair.getByRole('button', { name: 'Nowa sprawa' }).click();
    await chair.getByLabel('Co jest do zrobienia').fill('Wysłać uchwałę do Rektora');
    await chair.getByLabel('Osoba odpowiedzialna').selectOption({ label: ala.name });
    await chair.getByLabel('Termin').fill(day(1));
    await chair.getByRole('button', { name: 'Dodaj sprawę' }).click();
    await expect(chair.getByRole('listitem').filter({ hasText: 'Wysłać uchwałę do Rektora' })).toContainText(ala.name);
    await chair.screenshot({ path: test.info().outputPath('01-uchwala.png') });
  });

  await test.step('Przypomnienie wychodzi raz, a po zmianie terminu znowu', async () => {
    const ecdh = createECDH('prime256v1');
    const { error } = await db.from('push_subscriptions').insert({
      profile_id: ala.id, endpoint: 'https://127.0.0.1:9/nobody', p256dh: ecdh.generateKeys('base64url'), auth: randomBytes(16).toString('base64url'),
    });
    expect(error).toBeNull();
    const cron = async () => {
      const res = await fetch(`${baseURL}/api/cron/reminders`, { headers: { authorization: `Bearer ${process.env.CRON_SECRET}` } });
      expect(res.status).toBe(200);
      return ((await res.json()) as { tasks: { kind: string }[] }).tasks.map((t) => t.kind);
    };
    expect(await cron()).toEqual(['task_tomorrow']);
    expect(await cron()).toEqual([]);
    await chair.getByRole('button', { name: 'Zmień: Wysłać uchwałę do Rektora' }).click();
    await chair.getByLabel('Termin').fill(day(-1));
    await chair.getByRole('button', { name: 'Zapisz', exact: true }).click();
    await expect(chair.getByText('po terminie:', { exact: false })).toBeVisible();
    expect(await cron()).toEqual(['task_overdue']);
  });

  await test.step('Osoba odpowiedzialna zmienia status, inni tylko widzą', async () => {
    await alaPhone.goto(`/${SLUG}/tasks`);
    await expect(alaPhone.getByRole('heading', { name: 'Twoje' })).toBeVisible();
    await expect(alaPhone.getByRole('link', { name: '1/2026-2027/RS' })).toBeVisible();
    await alaPhone.screenshot({ path: test.info().outputPath('02-telefon.png') });
    await alaPhone.getByRole('button', { name: 'Zmień: Wysłać uchwałę do Rektora' }).click();
    await expect(alaPhone.getByLabel('Osoba odpowiedzialna')).toHaveCount(0);
    await alaPhone.getByRole('radio', { name: 'W toku' }).click();
    await alaPhone.getByLabel('Co się dzieje w sprawie').fill('Czekamy na podpis.');
    await alaPhone.screenshot({ path: test.info().outputPath('03-status.png') });
    await alaPhone.getByRole('button', { name: 'Zapisz', exact: true }).click();
    await expect(alaPhone.getByText('Czekamy na podpis.')).toBeVisible();

    await bartekPhone.goto(`/${SLUG}/tasks`);
    await expect(bartekPhone.getByText('Czekamy na podpis.')).toBeVisible();
    await expect(bartekPhone.getByText('W toku', { exact: true })).toBeVisible();
    await expect(bartekPhone.getByRole('button', { name: /^Zmień:/ })).toHaveCount(0);
    await expect(bartekPhone.getByRole('button', { name: 'Nowa sprawa' })).toHaveCount(0);
  });

  await test.step('Następne posiedzenie pokazuje sprawę, dopóki nie jest zrobiona', async () => {
    await chair.goto(`/${SLUG}/sessions/${next}`);
    await expect(chair.getByRole('heading', { name: 'Sprawy do rozliczenia' })).toBeVisible();
    await chair.screenshot({ path: test.info().outputPath('04-posiedzenie.png'), fullPage: true });
    await chair.getByRole('button', { name: 'Zmień: Wysłać uchwałę do Rektora' }).click();
    await chair.getByRole('radio', { name: 'Zrobione' }).click();
    await chair.getByRole('button', { name: 'Zapisz', exact: true }).click();
    await expect(chair.getByRole('heading', { name: 'Sprawy do rozliczenia' })).toHaveCount(0);
    await alaPhone.reload();
    await expect(alaPhone.getByRole('heading', { name: 'Zrobione' })).toBeVisible();
  });

  expect(problems).toEqual([]);
});
