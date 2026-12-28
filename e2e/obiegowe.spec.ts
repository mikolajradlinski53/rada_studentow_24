import { test, expect, type Page } from '@playwright/test';
import { DESKTOP, assertLocalApp, createCouncil, database, openDevice, signIn } from './setup';

// Votes by circulation: one ended early and adopted, one that ran out without a quorum.
const SLUG = 'obieg';

test('głosowania obiegowe', async ({ browser, baseURL }) => {
  await assertLocalApp(baseURL!);
  const problems: string[] = [];
  const council = await createCouncil({ slug: SLUG, short: 'RO', names: ['Ala Pierwsza', 'Bartek Drugi', 'Celina Trzecia'], kr: false });
  const db = database();
  const chair = await openDevice(browser, 'przewodnicząca', problems, DESKTOP);
  const [ala, bartek] = await Promise.all(['Ala', 'Bartek'].map((n) => openDevice(browser, n, problems)));
  await Promise.all(([[chair, council.chair], [ala, council.councillors[0]], [bartek, council.councillors[1]]] as const)
    .map(async ([page, account]) => { await signIn(page, account); await page.waitForURL(`**/${SLUG}/sessions`); }));

  const open = async (title: string, secret: boolean, file?: string) => {
    await chair.goto(`/${SLUG}/circular/new`);
    await expect(async () => { // typing before hydration is lost
      await chair.getByLabel('W sprawie').fill(title);
      await expect(chair.getByRole('button', { name: 'Otwórz głosowanie' })).toBeEnabled({ timeout: 1000 });
    }).toPass();
    await chair.locator('#c-body').fill(`Rada przyjmuje: ${title}.`);
    if (file) {
      await chair.locator('input[type=file]').setInputFiles({ name: file, mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 probny protokol') });
      await expect(chair.getByText(file)).toBeVisible();
      await chair.screenshot({ path: test.info().outputPath('00-formularz.png'), fullPage: true });
    }
    if (secret) await chair.getByRole('radio', { name: 'Tajne' }).click();
    await chair.getByRole('button', { name: 'Otwórz głosowanie' }).click();
    await chair.waitForURL(/\/circular\/[0-9a-f-]{36}$/);
    return chair.url().split('/').pop()!;
  };
  const pick = async (page: Page, choice: string) => {
    await page.getByRole('button', { name: choice, exact: true }).click();
    await page.getByRole('button', { name: 'Potwierdzam' }).click();
  };

  await test.step('Jawne: radni głosują zdalnie, przewodnicząca kończy przed terminem', async () => {
    const id = await open('zakupu namiotu', false, 'Protokół z posiedzenia.pdf');
    await ala.goto(`/${SLUG}/sessions`);
    await ala.locator(`a[href$="/circular/${id}"]`).first().click();
    await expect(ala.getByText('Rada przyjmuje: zakupu namiotu.')).toBeVisible();
    // The file added in the form opens on a councillor's phone.
    const file = ala.getByRole('link', { name: /Protokół z posiedzenia\.pdf/ });
    await expect(file).toHaveAttribute('href', /^http/);
    const opened = await ala.request.get((await file.getAttribute('href'))!);
    expect(await opened.text()).toBe('%PDF-1.4 probny protokol');
    await pick(ala, 'ZA');
    await expect(ala.getByText('Głos oddany')).toBeVisible();
    await ala.screenshot({ path: test.info().outputPath('01-telefon.png'), fullPage: true });
    await bartek.goto(`/${SLUG}/circular/${id}`);
    await pick(bartek, 'PRZECIW');
    await expect(bartek.getByText('Głos oddany')).toBeVisible();
    await expect(chair.getByText('osiągnięte')).toBeVisible();
    await expect(chair.getByText('2 / 2')).toBeVisible();
    // No result and no choices before the end.
    await expect(chair.getByText('Kto jak głosował')).toHaveCount(0);
    await chair.getByRole('button', { name: 'Zakończ przed terminem' }).click();
    await expect(chair.getByText('Głosowanie obiegowe zakończone')).toBeVisible();
    await expect(chair.getByText('Za 1 · Przeciw 1 · Wstrzymało się 0')).toBeVisible();
    await expect(chair.getByText('Kto jak głosował')).toBeVisible();
  });

  await test.step('Remis rozstrzyga przewodnicząca, z wyniku powstaje uchwała', async () => {
    await chair.screenshot({ path: test.info().outputPath('02-remis.png'), fullPage: true });
    await chair.getByRole('button', { name: 'ZA', exact: true }).click();
    await chair.getByRole('link', { name: 'Otwórz uchwałę' }).click();
    await chair.waitForURL(/\/resolutions\/[0-9a-f-]{36}$/);
    await expect(chair.getByText('zakupu namiotu').first()).toBeVisible();
  });

  await test.step('Zaplanowane: otwiera się samo, przyjęcie protokołu nie tworzy uchwały', async () => {
    await chair.goto(`/${SLUG}/circular/new`);
    await expect(async () => {
      await chair.getByLabel('W sprawie').fill('przyjęcia protokołu z posiedzenia');
      await expect(chair.getByRole('radio', { name: 'Nie twórz' })).toBeChecked({ timeout: 1000 });
    }).toPass();
    await chair.locator('input[type=file]').setInputFiles({ name: 'protokol.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4') });
    await chair.getByRole('radio', { name: 'O wybranej godzinie' }).click();
    await chair.screenshot({ path: test.info().outputPath('04-planowanie.png'), fullPage: true });
    await chair.getByRole('button', { name: 'Zaplanuj głosowanie' }).click();
    await chair.waitForURL(/\/circular\/[0-9a-f-]{36}$/);
    const id = chair.url().split('/').pop()!;
    await expect(chair.getByText('Głosowanie obiegowe zaplanowane')).toBeVisible();

    await ala.goto(`/${SLUG}/sessions`);
    await expect(ala.locator(`a[href$="/circular/${id}"]`).first()).toContainText('Zaplanowane');
    await ala.goto(`/${SLUG}/circular/${id}`);
    await expect(ala.getByRole('link', { name: /protokol\.pdf/ })).toHaveAttribute('href', /^http/);
    await expect(ala.getByText(/^Zagłosujesz od/)).toBeVisible();
    await expect(ala.getByRole('button', { name: 'ZA', exact: true })).toHaveCount(0);
    await ala.screenshot({ path: test.info().outputPath('05-zaplanowane-telefon.png'), fullPage: true });

    // Its hour comes; nobody touches anything, the database timer (every minute) opens it.
    const { error } = await db.from('votes').update({ opens_at: new Date(Date.now() - 1000).toISOString() }).eq('session_id', id);
    expect(error).toBeNull();
    await expect.poll(async () => (await db.from('votes').select('status').eq('session_id', id).single()).data?.status, { timeout: 90_000 }).toBe('open');
    await expect(ala.getByRole('button', { name: 'ZA', exact: true })).toBeVisible({ timeout: 40_000 });
    await Promise.all([ala, bartek].map(async (p) => {
      if (p === bartek) await p.goto(`/${SLUG}/circular/${id}`);
      await pick(p, 'ZA');
      await expect(p.getByText('Głos oddany')).toBeVisible();
    }));
    await expect(chair.getByText('2 / 2')).toBeVisible();
    await chair.getByRole('button', { name: 'Zakończ przed terminem' }).click();
    await expect(chair.getByText('Za 2 · Przeciw 0 · Wstrzymało się 0')).toBeVisible();
    await expect(chair.getByRole('button', { name: 'Utwórz uchwałę' })).toBeVisible();
    expect((await db.from('resolutions').select('id').eq('session_id', id)).data).toEqual([]);
    await chair.screenshot({ path: test.info().outputPath('06-przyjety.png'), fullPage: true });
  });

  await test.step('Tajne: po terminie nie da się głosować, a bez kworum nic nie przechodzi', async () => {
    const id = await open('zmiany logo', true);
    await Promise.all([ala, bartek].map((p) => p.goto(`/${SLUG}/circular/${id}`)));
    await pick(ala, 'ZA');
    await expect(ala.getByText('Głos oddany')).toBeVisible();
    await expect(bartek.getByRole('button', { name: 'ZA', exact: true })).toBeVisible();
    const { error } = await db.from('votes').update({ closes_at: new Date(Date.now() - 60_000).toISOString() }).eq('session_id', id);
    expect(error).toBeNull();
    const late = bartek.waitForEvent('dialog');
    await pick(bartek, 'ZA');
    expect((await late).message()).toBe('Termin głosowania minął.');
    expect(problems.splice(0)).toEqual(['Bartek: komunikat „Termin głosowania minął.”']);

    await chair.reload();
    await expect(chair.getByText('Głosowanie obiegowe zakończone')).toBeVisible();
    await expect(chair.getByText('Zagłosowało 1 z wymaganych 2.')).toBeVisible();
    await expect(chair.getByText('Kto jak głosował')).toHaveCount(0);
    await expect(chair.getByRole('button', { name: 'Utwórz uchwałę' })).toHaveCount(0);
    await chair.screenshot({ path: test.info().outputPath('03-bez-kworum.png'), fullPage: true });
  });

  expect(problems).toEqual([]);
});
