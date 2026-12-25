import { test, expect, type Page } from '@playwright/test';
import { BEAMER, DESKTOP, assertLocalApp, createCouncil, database, openDevice, signIn, watch } from './setup';

// A rehearsal in the real council of 15: quorum from its participants, no resolutions, no trace after.
const SLUG = 'tryb-probny';

test('posiedzenie próbne w jeden klik', async ({ browser, baseURL }) => {
  await assertLocalApp(baseURL!);
  const problems: string[] = [];
  const names = Array.from({ length: 15 }, (_, i) => `Osoba ${String(i + 1).padStart(2, '0')}`);
  const council = await createCouncil({ slug: SLUG, short: 'RT', names, kr: false });
  const db = database();
  const chair = await openDevice(browser, 'przewodnicząca', problems, DESKTOP);
  const phones = await Promise.all(names.slice(0, 2).map((n) => openDevice(browser, n, problems)));
  let id = '';

  await test.step('Utworzenie próby dla 3 osób', async () => {
    await Promise.all([[chair, council.chair] as const, ...phones.map((p, i) => [p, council.councillors[i]] as const)]
      .map(async ([page, account]) => { await signIn(page, account); await page.waitForURL(`**/${SLUG}/sessions`); }));
    await chair.goto(`/${SLUG}/sessions/new`);
    await chair.getByLabel('Nazwa').fill('Trening');
    await chair.getByLabel('Data').fill(new Date(Date.now() + 86_400_000).toISOString().slice(0, 10));
    await chair.getByRole('checkbox', { name: 'Posiedzenie próbne' }).check();
    await chair.getByLabel('Ilu radnych bierze udział').fill('3');
    await chair.screenshot({ path: test.info().outputPath('01-nowa-proba.png'), fullPage: true });
    await chair.getByRole('radio', { name: 'Pusty' }).click();
    await chair.getByRole('button', { name: 'Utwórz posiedzenie' }).click();
    await chair.waitForURL(/\/sessions\/[0-9a-f-]{36}$/);
    id = chair.url().split('/').pop()!;
    await expect(chair.getByRole('heading', { name: 'Próba: Trening' })).toBeVisible();
    await expect(chair.getByText('Próba', { exact: true })).toBeVisible();
    const { error } = await db.from('agenda_items').insert({ session_id: id, position: 1, title: 'Budżet', item_type: 'resolution', vote_type: 'open', approval_status: 'approved' });
    expect(error).toBeNull();
  });

  await test.step('Dwie osoby z trzech dają kworum', async () => {
    await chair.reload();
    await chair.getByRole('button', { name: 'Otwórz posiedzenie' }).click();
    await chair.waitForURL('**/live');
    const projector = await chair.context().newPage();
    watch(projector, 'rzutnik', problems);
    await projector.setViewportSize(BEAMER);
    await projector.goto(`/${SLUG}/projector/${id}`);
    await expect(projector.getByText('Próba: Trening')).toBeVisible();
    for (const n of names.slice(0, 2)) {
      const present = chair.getByRole('radiogroup', { name: `Status: ${n}` }).getByRole('radio', { name: 'Obecny', exact: true });
      await present.click();
      await expect(present).toBeChecked();
    }
    await expect(projector.getByText('2 / 3')).toBeVisible();
    await expect(projector.getByText('Kworum', { exact: true })).toBeVisible();
    await projector.screenshot({ path: test.info().outputPath('02-rzutnik.png') });
  });

  await test.step('Przyjęte głosowanie nie tworzy uchwały', async () => {
    await Promise.all(phones.map((p) => p.goto(`/${SLUG}/sessions/${id}/live`)));
    await chair.getByRole('button', { name: 'Głosuj jawnie' }).click();
    await Promise.all(phones.map(async (p: Page) => {
      await p.getByRole('button', { name: 'ZA', exact: true }).click();
      await p.getByRole('button', { name: 'Potwierdzam' }).click();
      await expect(p.getByText('Głos oddany')).toBeVisible();
    }));
    await chair.getByRole('button', { name: 'Zakończ głosowanie' }).click();
    await expect(chair.getByText('Kto jak głosował').first()).toBeVisible();
    const { data: vote } = await db.from('votes').select('result').eq('session_id', id).single();
    expect(vote?.result).toBe('passed');
    await chair.getByRole('button', { name: 'Zamknij posiedzenie' }).click();
    await expect(chair.getByRole('button', { name: 'Zamknij posiedzenie' })).toBeHidden();
    const { count } = await db.from('resolutions').select('id', { count: 'exact', head: true }).eq('term_id', council.termId);
    expect(count).toBe(0);
  });

  await test.step('Usunięcie próby', async () => {
    await phones[0].goto(`/${SLUG}/sessions/${id}`);
    await expect(phones[0].getByRole('heading', { name: 'Próba: Trening' })).toBeVisible();
    await expect(phones[0].getByRole('button', { name: 'Usuń próbę' })).toHaveCount(0);
    await chair.goto(`/${SLUG}/sessions/${id}`);
    await expect(chair.getByRole('button', { name: 'Usuń próbę' })).toBeVisible();
    await expect(chair.getByRole('heading', { name: 'Uchwały', exact: true })).toHaveCount(0);
    await chair.screenshot({ path: test.info().outputPath('03-po-probie.png'), fullPage: true });
    await chair.getByRole('button', { name: 'Usuń próbę' }).click();
    await chair.waitForURL(`**/${SLUG}/sessions`);
    await expect(chair.getByText('Próba: Trening')).toHaveCount(0);
    const { count } = await db.from('sessions').select('id', { count: 'exact', head: true }).eq('id', id);
    expect(count).toBe(0);
  });

  expect(problems).toEqual([]);
});
