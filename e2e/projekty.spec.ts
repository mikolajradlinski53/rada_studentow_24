import { test, expect } from '@playwright/test';
import { DESKTOP, assertLocalApp, createCouncil, database, openDevice, signIn } from './setup';

// A councillor's own resolution: draft, support, agenda, an amendment, the vote.
const SLUG = 'projekty';
const TITLE = 'Dofinansowanie balu';

test('projekt radnego od szkicu do uchwały z poprawką', async ({ browser, baseURL }) => {
  await assertLocalApp(baseURL!);
  const problems: string[] = [];
  const council = await createCouncil({ slug: SLUG, short: 'RP', names: ['Ala Pierwsza', 'Bartek Drugi'], kr: false });
  const db = database();
  const { data: sitting, error } = await db.from('sessions').insert({
    organ_id: council.organId, term_id: council.termId, title: 'Styczniowe', status: 'scheduled', attendance_mode: 'chair',
    scheduled_at: new Date(Date.now() + 5 * 86_400_000).toISOString(),
  }).select('id').single();
  expect(error).toBeNull();
  const ala = await openDevice(browser, 'Ala', problems);
  const bartek = await openDevice(browser, 'Bartek', problems);
  const chair = await openDevice(browser, 'przewodnicząca', problems, DESKTOP);
  await Promise.all(([[ala, council.councillors[0]], [bartek, council.councillors[1]], [chair, council.chair]] as const).map(async ([page, account]) => {
    await signIn(page, account);
    await page.waitForURL(`**/${SLUG}/sessions`);
    await page.goto(`/${SLUG}/proposals`);
  }));
  const shot = (name: string) => ({ path: test.info().outputPath(`${name}.png`), fullPage: true });

  await test.step('Szkic widzi tylko autorka', async () => {
    await ala.getByRole('button', { name: 'Nowy projekt' }).click();
    await ala.getByLabel('Tytuł').fill(TITLE);
    await ala.getByLabel('Treść uchwały').fill('Rada przeznacza 2000 zł na bal. Rada dziękuje organizatorom.');
    await ala.getByLabel(/Uzasadnienie/).fill('Bal jest co roku.');
    await ala.screenshot(shot('01-formularz'));
    await ala.getByRole('button', { name: 'Zapisz szkic' }).click();
    await expect(ala.getByRole('heading', { name: 'Twoje szkice' })).toBeVisible();
    for (const page of [bartek, chair]) {
      await page.reload();
      await expect(page.getByText('Nie ma jeszcze projektów')).toBeVisible();
    }
  });

  await test.step('Poparcie znika po zmianie tekstu', async () => {
    const card = ala.getByRole('article', { name: TITLE });
    await card.getByRole('button', { name: 'Pokaż radzie' }).click();
    await expect(ala.getByRole('heading', { name: 'Zbierają poparcie' })).toBeVisible();
    await expect(card.getByRole('button', { name: 'Popieram' })).toHaveCount(0);
    await bartek.reload();
    await bartek.getByRole('button', { name: 'Popieram' }).click();
    await expect(bartek.getByRole('button', { name: 'Popierasz' })).toBeVisible();
    await expect(bartek.getByText('1 osoba popiera')).toBeVisible();
    await ala.reload();
    await card.getByRole('button', { name: 'Popraw', exact: true }).click();
    await ala.getByLabel('Treść uchwały').fill('Rada przeznacza 1000 zł na bal. Rada dziękuje organizatorom.');
    await expect(ala.getByText('poparcie zacznie się od zera', { exact: false })).toBeVisible();
    await ala.getByRole('button', { name: 'Zapisz', exact: true }).click();
    await expect(card.getByText('1000 zł', { exact: false })).toBeVisible();
    await expect(card.getByText('1 osoba popiera')).toHaveCount(0);
    await bartek.reload();
    await bartek.getByRole('button', { name: 'Popieram' }).click();
    await expect(bartek.getByText('1 osoba popiera')).toBeVisible();
    await bartek.screenshot(shot('02-poparcie'));
  });

  await test.step('Prezydium dodaje projekt do porządku obrad', async () => {
    const card = ala.getByRole('article', { name: TITLE });
    await card.getByRole('button', { name: 'Wyślij do prezydium' }).click();
    await expect(ala.getByRole('heading', { name: 'U prezydium' })).toBeVisible();
    await expect(card.getByRole('button', { name: 'Popraw', exact: true })).toHaveCount(0);
    await chair.reload();
    await chair.getByRole('button', { name: 'Do porządku obrad' }).click();
    await chair.getByRole('button', { name: 'Dodaj punkt' }).click();
    await expect(chair.getByRole('link', { name: 'W porządku obrad: Styczniowe' })).toBeVisible();
    await chair.screenshot(shot('03-prezydium'));
  });

  await test.step('Poprawka: rada widzi różnicę', async () => {
    await Promise.all([ala, bartek].map((p) => p.goto(`/${SLUG}/sessions/${sitting!.id}`)));
    await bartek.getByRole('button', { name: 'Zaproponuj poprawkę' }).click();
    const text = bartek.getByLabel('Treść projektu');
    await expect(bartek.getByRole('button', { name: 'Zgłoś poprawkę' })).toBeDisabled();
    await text.fill((await text.inputValue()).replace('1000', '3000'));
    await expect(bartek.getByLabel('Podgląd zmiany').locator('ins')).toHaveText('3000');
    await bartek.waitForTimeout(800);
    await bartek.screenshot(shot('04-poprawka-formularz'));
    await bartek.getByRole('button', { name: 'Zgłoś poprawkę' }).click();
    for (const page of [bartek, ala]) { // Ala's page hears about it by itself
      const card = page.getByRole('article', { name: 'Poprawka 1' });
      await expect(card.locator('del')).toHaveText('1000');
      await expect(card.locator('ins')).toHaveText('3000');
    }
    await expect(ala.getByRole('button', { name: 'Wycofaj' })).toHaveCount(0);
    await ala.waitForTimeout(800);
    await ala.screenshot(shot('05-poprawka-u-radnej'));
  });

  await test.step('Najpierw głosowanie nad poprawką, potem nad uchwałą', async () => {
    await db.from('sessions').update({ status: 'in_progress', opened_at: new Date().toISOString() }).eq('id', sitting!.id);
    await db.from('attendance').insert(council.councillors.map((c) => ({ session_id: sitting!.id, mandate_id: c.mandateId, status: 'present' })));
    await Promise.all([ala, bartek, chair].map((p) => p.goto(`/${SLUG}/sessions/${sitting!.id}/live`)));
    await expect(chair.getByText('Najpierw poprawki')).toBeVisible();
    await expect(chair.getByRole('button', { name: 'Głosuj jawnie' })).toHaveCount(0);
    await chair.screenshot(shot('06-prowadzaca'));
    await chair.getByRole('button', { name: 'Głosuj poprawkę jawnie' }).click();

    const vote = async () => {
      for (const page of [ala, bartek]) {
        await page.getByRole('button', { name: 'ZA', exact: true }).click();
        await page.getByRole('button', { name: 'Potwierdzam' }).click();
        await expect(page.getByText('Głos oddany')).toBeVisible();
      }
      await expect(chair.getByText('2 / 2 głosów')).toBeVisible();
      await chair.getByRole('button', { name: 'Zakończ głosowanie' }).click();
    };
    await expect(ala.getByText('Zamiast „1000” wpisać „3000”?')).toBeVisible();
    await ala.screenshot(shot('07-glosowanie-telefon'));
    await vote();
    const card = ala.getByRole('article', { name: 'Poprawka 1' });
    await expect(card.getByText('Przyjęta', { exact: true })).toBeVisible();
    await ala.getByText('Treść projektu').click();
    await expect(ala.getByText('Rada przeznacza 3000 zł na bal. Rada dziękuje organizatorom.')).toBeVisible();
    await ala.screenshot(shot('08-po-poprawce'));

    await chair.getByRole('button', { name: 'Głosuj jawnie' }).click();
    await expect(ala.getByRole('button', { name: 'ZA', exact: true })).toBeVisible();
    await expect(ala.getByRole('button', { name: 'Zaproponuj poprawkę' })).toHaveCount(0);
    await vote();
    await expect(async () => {
      const { data } = await db.from('resolutions').select('title, body').eq('session_id', sitting!.id);
      expect(data).toHaveLength(1);
      expect(data![0].body).toContain('Rada przeznacza 3000 zł na bal.');
    }).toPass();
  });

  await test.step('Protokół mówi o poprawce', async () => {
    await chair.goto(`/${SLUG}/sessions/${sitting!.id}/protocol`);
    await expect(chair.getByText('Poprawka 1', { exact: false }).first()).toBeVisible();
    await expect(chair.getByText('zamiast „1000” wpisać „3000”', { exact: false }).first()).toBeVisible();
    await chair.screenshot(shot('09-protokol'));
  });

  expect(problems).toEqual([]);
});
