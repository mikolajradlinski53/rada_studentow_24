import { test, expect, type Page } from '@playwright/test';
import { assertLocalApp, createCouncil, database, openDevice, signIn } from './setup';

// A whole sitting run from the chair's tablet, following the suggested step each time.
const SLUG = 'prowadzacy';
const TABLET = { width: 1024, height: 768 };

test('posiedzenie prowadzone z tabletu', async ({ browser, baseURL }) => {
  await assertLocalApp(baseURL!);
  const problems: string[] = [];
  const council = await createCouncil({ slug: SLUG, short: 'RP', names: ['Ala Pierwsza', 'Bartek Drugi', 'Celina Trzecia'], kr: false });
  const [ala, bartek] = council.councillors;
  const db = database();
  const { data: sitting, error } = await db.from('sessions').insert({
    organ_id: council.organId, term_id: council.termId, title: 'Z tabletu', status: 'scheduled', attendance_mode: 'chair',
    scheduled_at: new Date(Date.now() + 600_000).toISOString(), chaired_by: council.chair.id,
  }).select('id').single();
  if (error) throw error;
  const id = sitting.id as string;
  const { error: e2 } = await db.from('agenda_items').insert([
    { session_id: id, position: 1, title: 'Otwarcie', item_type: 'procedural' },
    { session_id: id, position: 2, title: 'Zakup namiotu', item_type: 'resolution', vote_type: 'open' },
    { session_id: id, position: 3, title: 'Wybór delegata', item_type: 'election' },
    { session_id: id, position: 4, title: 'Wolne wnioski', item_type: 'discussion' },
  ]);
  if (e2) throw e2;

  const tablet = await openDevice(browser, 'tablet', problems, TABLET);
  const phone = await openDevice(browser, 'Ala', problems);
  const other = await openDevice(browser, 'Bartek', problems);
  const shot = (page: Page, name: string, fullPage = false) => page.screenshot({ path: test.info().outputPath(`${name}.png`), fullPage });
  await signIn(tablet, council.chair, `/${SLUG}/prowadzenie/${id}`);
  await tablet.waitForURL('**/prowadzenie/**');
  const step = tablet.getByRole('region', { name: 'Następny krok' });
  const says = (text: string) => expect(step.getByRole('heading', { name: text })).toBeVisible({ timeout: 20_000 });

  await test.step('Radny nie wejdzie na ten ekran', async () => {
    await signIn(phone, ala, `/${SLUG}/prowadzenie/${id}`);
    await phone.waitForURL('**/prowadzenie/**');
    await expect(phone.getByText('Ten ekran jest dla osoby prowadzącej obrady.')).toBeVisible();
    await signIn(other, bartek);
    await other.waitForURL(`**/${SLUG}/sessions`);
  });

  await test.step('Otwarcie i obecność', async () => {
    await says('Otwórz posiedzenie');
    await step.getByRole('button', { name: 'Otwórz posiedzenie' }).click();
    await says('Sprawdź obecność');
    await expect(step.getByText('Do kworum brakuje 2 osób')).toBeVisible();
    await shot(tablet, '01-obecnosc');
    for (const c of [ala, bartek]) await tablet.getByRole('radiogroup', { name: `Status: ${c.name}` }).getByRole('radio', { name: 'Obecny', exact: true }).click();
    await says('1. Otwarcie');
    await step.getByRole('button', { name: 'Rozpocznij ten punkt' }).click();
    await says('2. Zakup namiotu');
    await expect(step.getByText('W tym punkcie będzie głosowanie.')).toBeVisible();
  });

  await Promise.all([phone, other].map((p) => p.goto(`/${SLUG}/sessions/${id}/live`)));

  await test.step('Dyskusja ma pierwszeństwo przed głosowaniem', async () => {
    await step.getByRole('button', { name: 'Przejdź do tego punktu' }).click();
    await says('Otwórz głosowanie');
    await phone.getByRole('button', { name: 'Zabierz głos' }).click();
    await says('Do głosu: Ala Pierwsza');
    await shot(tablet, '02-do-glosu');
    await step.getByRole('button', { name: 'Udziel głosu' }).click();
    await says('Głos ma Ala Pierwsza');
    await step.getByRole('button', { name: 'Zakończ wypowiedź' }).click();
    await says('Otwórz głosowanie');
  });

  await test.step('Głosowanie i wynik na tym samym ekranie', async () => {
    await step.getByRole('button', { name: 'Głosuj jawnie' }).click();
    await says('Trwa głosowanie');
    for (const p of [phone, other]) {
      await p.getByRole('button', { name: 'ZA', exact: true }).click();
      await p.getByRole('button', { name: 'Potwierdzam' }).click();
      await expect(p.getByText('Głos oddany')).toBeVisible();
    }
    await expect(tablet.getByText('Wszyscy obecni zagłosowali')).toBeVisible();
    await shot(tablet, '03-glosowanie');
    await tablet.getByRole('button', { name: 'Zakończ głosowanie' }).click();
    await says('3. Wybór delegata');
    await expect(tablet.getByText('Kto jak głosował').first()).toBeVisible();
    await shot(tablet, '04-wynik', true);
  });

  await test.step('Wybory', async () => {
    await step.getByRole('button', { name: 'Przejdź do tego punktu' }).click();
    await says('Otwórz wybory');
    await step.getByRole('button', { name: 'Otwórz wybory' }).click();
    await step.getByLabel('Kandydaci').fill('Ala Pierwsza\nBartek Drugi');
    await step.getByRole('button', { name: 'Otwórz głosowanie' }).click();
    for (const p of [phone, other]) {
      await p.getByRole('button', { name: 'Ala Pierwsza' }).click();
      await p.getByRole('button', { name: 'Oddaj głos' }).click();
      await expect(p.getByText('Głos oddany (tajnie)')).toBeVisible();
    }
    await tablet.getByRole('button', { name: 'Zakończ wybory' }).click();
    await expect(tablet.getByText('Ala Pierwsza · wybrany/a').first()).toBeVisible();
  });

  await test.step('Koniec porządku obrad', async () => {
    await says('4. Wolne wnioski');
    await step.getByRole('button', { name: 'Przejdź do tego punktu' }).click();
    await says('To już wszystko');
    await shot(tablet, '05-koniec', true);
    await step.getByRole('button', { name: 'Zamknij posiedzenie' }).click();
    await says('Posiedzenie zakończone');
    await expect(step.getByRole('link', { name: 'Przejdź do protokołu' })).toBeVisible();
    const { data } = await db.from('sessions').select('status').eq('id', id).single();
    expect(data!.status).toBe('protocol_pending');
  });

  await tablet.setViewportSize({ width: 390, height: 844 });
  await shot(tablet, '06-telefon-prowadzacego', true);
  expect(problems).toEqual([]);
});
