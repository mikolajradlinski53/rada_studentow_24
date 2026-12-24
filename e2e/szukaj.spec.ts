import { test, expect } from '@playwright/test';
import { DESKTOP, assertLocalApp, createCouncil, database, openDevice, signIn } from './setup';

// "Have we already resolved this?": search in every term and a hint while writing the agenda.
const SLUG = 'szukaj';

test('czy już to uchwalaliśmy', async ({ browser, baseURL }) => {
  await assertLocalApp(baseURL!);
  const problems: string[] = [];
  const council = await createCouncil({ slug: SLUG, short: 'RS', names: ['Ala Pierwsza'], kr: false });
  const db = database();
  const add = async (table: string, row: Record<string, unknown>) => {
    const { data, error } = await db.from(table).insert(row).select('id').single();
    if (error) throw new Error(`${table}: ${error.message}`);
    return data.id as string;
  };
  const { data: org } = await db.from('organizations').select('id').eq('slug', SLUG).single();
  const oldTerm = await add('terms', { organ_id: council.organId, label: '2025-2026', starts_at: '2025-10-01', ends_at: '2026-09-30', is_active: false });
  const session = (term_id: string, title: string, status: string, days: number) =>
    add('sessions', { organ_id: council.organId, term_id, title, status, scheduled_at: new Date(Date.now() + days * 86_400_000).toISOString() });
  const old = await session(oldTerm, 'Dawne', 'closed', -300);
  const next = await session(council.termId, 'Następne', 'scheduled', 5);
  const resolution = (n: number, title: string, status: string) =>
    add('resolutions', { session_id: old, term_id: oldTerm, org_id: org!.id, number: n, signature: `Uchwała ${n}/2025-2026/RS`, title, status });
  await resolution(1, 'przyjęcia budżetu Juwenaliów', 'published');
  await resolution(2, 'zakupu namiotów na piknik', 'adopted');

  const chair = await openDevice(browser, 'przewodnicząca', problems, DESKTOP);
  const visitor = await openDevice(browser, 'student', problems);
  await signIn(chair, council.chair);
  await chair.waitForURL(`**/${SLUG}/sessions`);

  await test.step('Wyszukiwanie sięga poprzedniej kadencji i rozumie odmianę', async () => {
    await chair.goto(`/${SLUG}/resolutions`);
    await expect(chair.getByText('Brak uchwał')).toBeVisible();
    await chair.getByRole('searchbox').fill('namiot');
    await chair.getByRole('searchbox').press('Enter');
    await expect(chair.getByText('zakupu namiotów na piknik')).toBeVisible();
    await expect(chair.getByText('poprzednia kadencja')).toBeVisible();
    await expect(chair.getByText('przyjęcia budżetu Juwenaliów')).toHaveCount(0);
    await chair.screenshot({ path: test.info().outputPath('01-szukaj.png') });
  });

  await test.step('Publicznie widać tylko opublikowane', async () => {
    await visitor.goto(`/${SLUG}/rejestr?q=budzet`);
    await expect(visitor.getByText('przyjęcia budżetu Juwenaliów')).toBeVisible();
    await visitor.goto(`/${SLUG}/rejestr?q=namiot`);
    await expect(visitor.getByText('Nic nie znaleziono dla „namiot”')).toBeVisible();
  });

  await test.step('Podpowiedź przy dodawaniu punktu', async () => {
    await chair.goto(`/${SLUG}/sessions/${next}`);
    await expect(async () => { // clicking before hydration is lost
      await chair.getByRole('button', { name: 'Dodaj punkt' }).click({ timeout: 1000 });
      await expect(chair.locator('#agenda-title')).toBeVisible({ timeout: 1000 });
    }).toPass();
    await chair.getByRole('radio', { name: 'Uchwała', exact: true }).click();
    await chair.locator('#agenda-title').fill('Budżet Juwenaliów');
    await expect(chair.getByText('Podobne uchwały już są')).toBeVisible();
    await expect(chair.getByRole('link', { name: /przyjęcia budżetu Juwenaliów/ })).toBeVisible();
    await chair.screenshot({ path: test.info().outputPath('02-podpowiedz.png'), fullPage: true });
    await chair.locator('#agenda-title').fill('Regulamin akwarium');
    await expect(chair.getByText('Podobne uchwały już są')).toHaveCount(0);
  });

  expect(problems).toEqual([]);
});
