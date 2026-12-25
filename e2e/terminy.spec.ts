import { test, expect, type Page } from '@playwright/test';
import { DESKTOP, assertLocalApp, createCouncil, database, openDevice, signIn } from './setup';

// Finding a date: the chair proposes, councillors mark when they can come, the best one becomes a sitting.
const SLUG = 'terminy';

test('dobieranie terminu posiedzenia', async ({ browser, baseURL }) => {
  await assertLocalApp(baseURL!);
  const problems: string[] = [];
  const names = ['Ala Pierwsza', 'Bartek Drugi', 'Celina Trzecia', 'Darek Czwarty', 'Ela Piąta'];
  const council = await createCouncil({ slug: SLUG, short: 'RT', names, kr: false });
  const db = database();
  const day = (n: number) => new Date(Date.now() + n * 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Europe/Warsaw' });
  const shot = (page: Page, name: string) => page.screenshot({ path: test.info().outputPath(`${name}.png`), fullPage: true });

  const chair = await openDevice(browser, 'przewodnicząca', problems, DESKTOP);
  await signIn(chair, council.chair);
  await chair.waitForURL(`**/${SLUG}/sessions`);

  await test.step('Z formularza posiedzenia do pytania o terminy', async () => {
    await chair.goto(`/${SLUG}/sessions/new`);
    await chair.getByRole('link', { name: /Dobierz termin z radnymi/ }).click();
    const sheet = chair.getByRole('dialog', { name: 'Dobierz termin' });
    await expect(sheet).toBeVisible();
    await sheet.getByLabel('Data 1').fill(day(5));
    await sheet.getByRole('button', { name: 'Zapytaj radnych' }).click();
    await expect(sheet.getByRole('alert')).toHaveText('Podaj co najmniej dwa różne terminy.');
    await sheet.getByLabel('Data 2').fill(day(3));
    await sheet.getByLabel('Godzina 2').fill('18:30');
    await sheet.getByLabel('Data 3').fill(day(9));
    await shot(chair, '01-pytanie');
    await sheet.getByRole('button', { name: 'Zapytaj radnych' }).click();
    await expect(sheet).toHaveCount(0);
    await expect(chair.getByRole('checkbox')).toHaveCount(4); // three dates and "none of them"
    await expect(chair.getByRole('checkbox').first()).toContainText('18:30'); // by date, not as typed
    await expect(chair.getByText('Najlepszy termin')).toHaveCount(0);
  });

  const phones = await Promise.all(council.councillors.slice(0, 4).map(async (c) => {
    const page = await openDevice(browser, c.name, problems);
    await signIn(page, c, `/${SLUG}/polls`);
    await page.waitForURL(`**/${SLUG}/polls`);
    await expect(page.getByText('Zaznacz wszystkie terminy, w których możesz.')).toBeVisible();
    return page;
  }));

  await test.step('Radni zaznaczają, kiedy mogą', async () => {
    const answer = async (page: Page, picks: number[]) => {
      for (const i of picks) await page.getByRole('checkbox').nth(i).click();
      await page.getByRole('button', { name: 'Odpowiedz', exact: true }).click();
      await expect(page.getByText(/Odpowiedź zapisana/)).toBeVisible();
    };
    await answer(phones[0], [0, 1]);
    await answer(phones[1], [1]);
    // "None" takes the dates back, and a date takes "none" back.
    const box = phones[2].getByRole('checkbox');
    await box.nth(3).click();
    await box.nth(1).click();
    await expect(box.nth(3)).toHaveAttribute('aria-checked', 'false');
    await phones[2].getByRole('button', { name: 'Odpowiedz', exact: true }).click();
    await expect(phones[2].getByText(/Odpowiedź zapisana/)).toBeVisible();
    await answer(phones[3], [3]);
    await expect(phones[3].getByRole('link', { name: 'Zrób z tego posiedzenie' })).toHaveCount(0);
    await shot(phones[0], '02-telefon');
  });

  await test.step('Najlepszy termin staje się posiedzeniem', async () => {
    await expect(chair.getByText('Może 3 z 5 radnych. Wystarczy na kworum.')).toBeVisible();
    await expect(chair.getByText('Odpowiedziało 4 z 5')).toBeVisible();
    await expect(chair.getByText('Bez odpowiedzi: Ela Piąta')).toBeVisible();
    await shot(chair, '03-najlepszy');
    await chair.getByRole('link', { name: 'Zrób z tego posiedzenie' }).click();
    await expect(chair.getByLabel('Data')).toHaveValue(day(5));
    await expect(chair.getByLabel('Godzina')).toHaveValue('17:00');
    await chair.getByLabel('Nazwa').fill('Styczniowe');
    await chair.getByRole('button', { name: 'Utwórz posiedzenie' }).click();
    await chair.waitForURL(/\/sessions\/[0-9a-f-]{36}$/);
    const id = chair.url().split('/').pop()!;
    const { data: poll } = await db.from('polls').select('session_id, closed_at').single();
    expect(poll!.session_id).toBe(id);
    expect(poll!.closed_at).not.toBeNull();
    await phones[1].reload();
    await expect(phones[1].getByText('Zakończona')).toBeVisible();
    await phones[1].getByRole('link', { name: 'Zobacz posiedzenie' }).click();
    await expect(phones[1].getByRole('heading', { name: 'Styczniowe' })).toBeVisible();
  });

  expect(problems).toEqual([]);
});
