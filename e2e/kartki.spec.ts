import { test, expect } from '@playwright/test';
import { DESKTOP, assertLocalApp, createCouncil, database, openDevice, signIn } from './setup';

// The network was gone: the council voted on the printed set. And: what changed since the last visit.
const SLUG = 'kartki';

test('zestaw do druku, wyniki z kartek i oznaczenia zmian', async ({ browser, baseURL }) => {
  await assertLocalApp(baseURL!);
  const problems: string[] = [];
  const council = await createCouncil({ slug: SLUG, short: 'RK', names: ['Ala Pierwsza', 'Bartek Drugi', 'Celina Trzecia'], kr: false });
  const db = database();
  const must = async <T,>(q: PromiseLike<{ data: T; error: { message: string } | null }>) => { const { data, error } = await q; if (error) throw new Error(error.message); return data; };
  const { id } = (await must(db.from('sessions').insert({
    organ_id: council.organId, term_id: council.termId, title: 'Styczniowe', status: 'scheduled', mode: 'in_person', location: 'Sala 1',
    chaired_by: council.chair.id, scheduled_at: new Date(Date.now() + 86_400_000).toISOString(),
  }).select('id').single()))!;
  const items = (await must(db.from('agenda_items').insert([
    { session_id: id, position: 1, title: 'Otwarcie', item_type: 'procedural' },
    { session_id: id, position: 2, title: 'Zakup namiotu', item_type: 'resolution', vote_type: 'open', description: 'Rada zgadza się na zakup.' },
    { session_id: id, position: 3, title: 'Opinia o kandydacie', item_type: 'opinion', vote_type: 'secret' },
  ]).select('id, position')))!;
  const link = `/${SLUG}/sessions/${id}`;
  const chair = await openDevice(browser, 'przewodnicząca', problems, DESKTOP);
  const ala = await openDevice(browser, 'Ala', problems);
  await Promise.all(([[chair, council.chair], [ala, council.councillors[0]]] as const).map(async ([page, who]) => {
    await signIn(page, who, link); await page.waitForURL(`**${link}`);
  }));

  await test.step('Radna widzi, co doszło od jej ostatniej wizyty', async () => {
    await expect(ala.getByText('Zakup namiotu')).toBeVisible();
    const seen = () => ala.evaluate((k) => localStorage.getItem(k), `agenda-seen-${id}`);
    await expect.poll(seen).not.toBeNull();
    await expect(ala.getByText(/Od Twojej ostatniej wizyty/)).toHaveCount(0); // the first visit: everything is new, so nothing is marked
    await must(db.from('agenda_items').insert({ session_id: id, position: 4, title: 'Wolne wnioski', item_type: 'discussion' }).select('id'));
    await must(db.from('agenda_items').update({ title: 'Zakup namiotu i stołów' }).eq('id', items[1].id).select('id'));
    await must(db.from('agenda_attachments').insert({ agenda_item_id: items[0].id, file_name: 'oferta.pdf', file_url: 'x/oferta.pdf' }).select('id'));
    await ala.evaluate((k) => { const v = JSON.parse(localStorage.getItem(k)!); v.at -= 3_600_000; localStorage.setItem(k, JSON.stringify(v)); }, `agenda-seen-${id}`);
    await ala.reload();
    await expect(ala.getByText('Od Twojej ostatniej wizyty: 1 nowy punkt, 1 zmieniony punkt, 1 nowy plik.')).toBeVisible();
    await expect(ala.getByText('Nowy punkt', { exact: true })).toBeVisible();
    await ala.screenshot({ path: test.info().outputPath('01-zmiany.png'), fullPage: true });
    await ala.reload(); // still the same visit
    await expect(ala.getByText(/Od Twojej ostatniej wizyty/)).toBeVisible();
    await expect(ala.getByRole('link', { name: 'Zestaw do druku' })).toHaveCount(0);
    expect((await ala.request.get(`${link}/druk`)).ok() && (await (await ala.request.get(`${link}/druk`)).text()).includes('Lista obecności')).toBe(false);
  });

  await test.step('Zestaw do druku', async () => {
    await chair.getByRole('link', { name: 'Zestaw do druku' }).click();
    await chair.waitForURL('**/druk');
    await expect(chair.getByRole('heading', { name: 'Lista obecności' })).toBeVisible();
    await expect(chair.getByText('Kworum: 2 z 3.')).toBeVisible();
    await expect(chair.getByRole('heading', { name: 'Karty do głosowania tajnego, punkt 3 (do rozcięcia)' })).toBeVisible();
    await expect(chair.getByText('Z P W')).toHaveCount(9); // 3 councillors x (1 vote + 2 spare)
    await chair.screenshot({ path: test.info().outputPath('02-druk-ekran.png'), fullPage: true });
    await chair.pdf({ path: test.info().outputPath('02-druk.pdf'), preferCSSPageSize: true, printBackground: true });
  });

  await test.step('Sieć wróciła: obecność i wyniki z kartek', async () => {
    await must(db.from('sessions').update({ status: 'in_progress', opened_at: new Date().toISOString() }).eq('id', id).select('id'));
    await must(db.from('attendance').insert(council.councillors.map((c) => ({ session_id: id, mandate_id: c.mandateId, status: 'present' }))).select('id'));
    await chair.goto(`${link}/live`);
    await chair.getByRole('button', { name: 'Wpisz z kartek' }).first().click();
    const sheet = chair.getByRole('dialog');
    await sheet.getByRole('radio', { name: 'Ala Pierwsza: Za', exact: true }).click();
    await sheet.getByRole('radio', { name: 'Bartek Drugi: Za', exact: true }).click();
    await sheet.getByRole('radio', { name: 'Celina Trzecia: Przeciw', exact: true }).click();
    await expect(sheet.getByText('Głosów: 3 · obecnych radnych: 3')).toBeVisible();
    await chair.screenshot({ path: test.info().outputPath('03-jawne.png') });
    await sheet.getByRole('button', { name: 'Zapisz wynik' }).click();
    await expect(sheet).toHaveCount(0);
    await expect(chair.getByText('Za: 2 · Przeciw: 1 · Wstrzym.: 0 · z kartek')).toBeVisible();

    await chair.getByRole('button', { name: 'Wpisz z kartek' }).click(); // only the opinion is left
    await sheet.getByLabel('Za', { exact: true }).fill('4');
    await expect(sheet.getByRole('button', { name: 'Zapisz wynik' })).toBeDisabled();
    await sheet.getByLabel('Za', { exact: true }).fill('3');
    await sheet.getByRole('button', { name: 'Zapisz wynik' }).click();
    await expect(chair.getByText('Pozytywnie: 3 · Negatywnie: 0 · Wstrzym.: 0 · z kartek')).toBeVisible();
    await expect(chair.getByRole('button', { name: 'Wpisz z kartek' })).toHaveCount(0);
    await chair.screenshot({ path: test.info().outputPath('04-po-wpisaniu.png'), fullPage: true });
  });

  await test.step('Protokół mówi, że głosowano na kartkach', async () => {
    await chair.goto(`${link}/protocol`);
    await chair.getByRole('button', { name: 'Złóż protokół z danych' }).click();
    await expect.poll(async () => (await db.from('protocols').select('body').eq('session_id', id).maybeSingle()).data?.body ?? '', { timeout: 20_000 })
      .toContain('(jawne, na kartkach)');
  });

  expect(problems).toEqual([]);
});
