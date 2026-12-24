import { test, expect } from '@playwright/test';
import { DESKTOP, assertLocalApp, createCouncil, database, openDevice, signIn } from './setup';

// From a student's idea to the council's answer.
const SLUG = 'petycje-proba';
const TITLE = 'Dłuższe godziny biblioteki';

test('petycja od wysłania do odpowiedzi', async ({ browser, baseURL }) => {
  await assertLocalApp(baseURL!);
  const problems: string[] = [];
  const council = await createCouncil({ slug: SLUG, short: 'RP', names: ['Ala Pierwsza'], kr: false });
  const db = database();
  const student = await openDevice(browser, 'student', problems);
  const other = await openDevice(browser, 'inna studentka', problems);
  const chair = await openDevice(browser, 'przewodnicząca', problems, DESKTOP);
  const member = await openDevice(browser, 'Ala', problems);

  expect((await student.goto(`/${SLUG}/petycje/nowa`))?.status()).toBe(404); // off by default
  const { error } = await db.from('organizations').update({ portal_sections: ['sittings', 'petitions'] }).eq('slug', SLUG);
  expect(error).toBeNull();
  const { data: sitting } = await db.from('sessions').insert({
    organ_id: council.organId, term_id: council.termId, title: 'Styczniowe', status: 'scheduled', scheduled_at: new Date(Date.now() + 10 * 86_400_000).toISOString(),
  }).select('id').single();
  await Promise.all([signIn(chair, council.chair), signIn(member, council.councillors[0])]);
  await Promise.all([chair, member].map((p) => p.waitForURL(`**/${SLUG}/sessions`)));

  await test.step('Student wysyła petycję, która czeka na zatwierdzenie', async () => {
    await student.goto(`/${SLUG}/portal`);
    await student.getByRole('link', { name: 'Napisz petycję' }).click();
    await expect(async () => { // typing before hydration is lost
      await student.getByLabel('Czego dotyczy').fill(TITLE);
      await student.getByLabel('Treść').fill('Biblioteka zamyka się o 18, a zajęcia kończą się o 20.');
      await student.getByLabel(/Kontakt do Ciebie/).fill('student-probny');
      await student.waitForTimeout(300);
      await expect(student.getByLabel('Czego dotyczy')).toHaveValue(TITLE, { timeout: 500 });
    }).toPass();
    await student.screenshot({ path: test.info().outputPath('01-formularz.png'), fullPage: true });
    await student.getByRole('button', { name: 'Wyślij do rady' }).click();
    await expect(student.getByText('Petycja wysłana')).toBeVisible();
    await student.goto(`/${SLUG}/petycje`);
    await expect(student.getByText('Nie ma jeszcze żadnej petycji')).toBeVisible();
  });

  await test.step('Radny nie ma dostępu do kolejki, przewodnicząca publikuje', async () => {
    // Streamed behind loading.tsx, so the status is 200: check what really arrives.
    await member.goto(`/${SLUG}/petitions`);
    await expect(member.getByText('This page could not be found.')).toBeVisible();
    const received = await (await member.request.get(`/${SLUG}/petitions`)).text();
    for (const secret of [TITLE, 'student-probny']) expect(received).not.toContain(secret);
    await chair.reload();
    await chair.getByRole('link', { name: /Petycje/ }).first().click();
    const card = chair.getByRole('article', { name: TITLE });
    await expect(card.getByText('student-probny')).toBeVisible();
    await card.getByRole('button', { name: 'Opublikuj' }).click();
    await expect(chair.getByRole('heading', { name: 'Opublikowane' })).toBeVisible();
  });

  await test.step('Dwie osoby popierają, każda raz', async () => {
    await student.reload();
    await student.getByRole('link', { name: new RegExp(TITLE) }).click();
    await student.waitForURL(/\/petycje\/[0-9a-f-]{36}$/);
    const url = student.url();
    await student.getByRole('button', { name: 'Popieram' }).click();
    await expect(student.getByText('Popierasz tę petycję')).toBeVisible();
    await expect(student.getByText('1 osoba popiera')).toBeVisible();
    await student.reload();
    await expect(student.getByRole('button', { name: 'Popieram' })).toHaveCount(0);
    await other.goto(url);
    await other.getByRole('button', { name: 'Popieram' }).click();
    await expect(other.getByText('2 osoby popierają')).toBeVisible();
    expect(await other.content()).not.toContain('student-probny');
  });

  await test.step('Petycja trafia do porządku obrad i dostaje odpowiedź', async () => {
    const card = chair.getByRole('article', { name: TITLE });
    await card.getByRole('button', { name: 'Do porządku obrad' }).click();
    await card.getByRole('button', { name: 'Dodaj punkt' }).click();
    await expect(card.getByText('W porządku obrad: Styczniowe')).toBeVisible();
    const { data: items } = await db.from('agenda_items').select('title').eq('session_id', sitting!.id);
    expect(items).toEqual([{ title: `Petycja: ${TITLE}` }]);
    await chair.screenshot({ path: test.info().outputPath('02-panel.png'), fullPage: true });
    await card.getByRole('button', { name: 'Odpowiedz' }).click();
    await card.getByLabel(/Odpowiedź rady/).fill('Od lutego biblioteka będzie otwarta do 21.');
    await card.getByRole('button', { name: 'Opublikuj odpowiedź' }).click();
    await expect(chair.getByRole('heading', { name: 'Z odpowiedzią' })).toBeVisible();

    await student.reload();
    await expect(student.getByText('Od lutego biblioteka będzie otwarta do 21.')).toBeVisible();
    await expect(student.getByRole('link', { name: /Na posiedzeniu: Styczniowe/ })).toBeVisible();
    await student.screenshot({ path: test.info().outputPath('03-odpowiedz.png'), fullPage: true });
    await student.goto(`/${SLUG}/portal`);
    await student.screenshot({ path: test.info().outputPath('04-portal.png'), fullPage: true });
  });

  expect(problems).toEqual([]);
});
