import { createECDH, randomBytes } from 'node:crypto';
import { test, expect } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import { DESKTOP, assertLocalApp, createCouncil, database, openDevice, signIn } from './setup';

// The date moves, then the sitting is called off and brought back. Who learns what.
const SLUG = 'zmiana-terminu';
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Europe/Warsaw' });

test('zmiana terminu, odwołanie i przywrócenie posiedzenia', async ({ browser, baseURL }) => {
  await assertLocalApp(baseURL!);
  const problems: string[] = [];
  const council = await createCouncil({ slug: SLUG, short: 'RT', names: ['Ala Pierwsza', 'Bartek Drugi'], kr: false });
  const [ala, bartek] = council.councillors;
  const db = database();
  const { data: sitting, error } = await db.from('sessions').insert({
    organ_id: council.organId, term_id: council.termId, title: 'Zimowe', status: 'scheduled', mode: 'in_person', location: 'Sala 1',
    chaired_by: council.chair.id, scheduled_at: new Date(Date.now() + 10 * 86_400_000).toISOString(),
  }).select('id').single();
  if (error) throw error;
  const id = sitting.id as string;
  const link = `/${SLUG}/sessions/${id}`;
  const ecdh = createECDH('prime256v1');
  for (const [table, row] of [
    ['agenda_items', ['Otwarcie', 'Budrzet', 'Wolne wnioski'].map((title, i) => ({ session_id: id, position: i + 1, title, item_type: 'discussion' }))],
    ['push_subscriptions', { profile_id: ala.id, endpoint: 'https://127.0.0.1:9/nobody', p256dh: ecdh.generateKeys('base64url'), auth: randomBytes(16).toString('base64url') }],
  ] as const) {
    const res = await db.from(table).insert(row as never);
    if (res.error) throw res.error;
  }
  await db.from('organizations').update({ portal_sections: ['sittings'] }).eq('slug', SLUG);
  const notified = async () => ((await db.from('push_events').select('event').eq('target_id', id)).data ?? []).map((e) => e.event).sort();

  const chair = await openDevice(browser, 'przewodnicząca', problems, DESKTOP);
  const alaPhone = await openDevice(browser, 'Ala', problems);
  const bartekPhone = await openDevice(browser, 'Bartek', problems);
  const visitor = await openDevice(browser, 'student', problems);

  await test.step('Link do posiedzenia prowadzi do niego także po zalogowaniu', async () => {
    await Promise.all(([[chair, council.chair], [alaPhone, ala], [bartekPhone, bartek]] as const).map(async ([page, who]) => {
      await signIn(page, who, link);
      await page.waitForURL(`**${link}`);
    }));
  });

  await test.step('Powód nieobecności widzi prowadząca, inni radni nie', async () => {
    await alaPhone.getByRole('button', { name: 'Będę', exact: true }).click();
    await expect(alaPhone.getByRole('button', { name: 'Będę', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await bartekPhone.getByRole('button', { name: 'Nie będę' }).click();
    await bartekPhone.getByLabel(/Usprawiedliwienie/).fill('kolokwium');
    await bartekPhone.getByRole('button', { name: 'Zapisz usprawiedliwienie' }).click();
    await expect(bartekPhone.getByText('Usprawiedliwienie: kolokwium')).toBeVisible();

    await chair.reload();
    await chair.getByRole('button', { name: 'Pokaż kto' }).click();
    await expect(chair.getByText('Bartek Drugi (kolokwium)')).toBeVisible();
    await alaPhone.reload();
    await expect(alaPhone.getByText('1 nie', { exact: true })).toBeVisible();
    expect(await (await alaPhone.request.get(link)).text()).not.toContain('kolokwium');
    const api = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false } });
    await api.auth.signInWithPassword({ email: ala.email, password: ala.password });
    expect((await api.from('session_rsvps').select('status').eq('session_id', id)).data).toEqual([{ status: 'yes' }]); // her own
  });

  await test.step('Nowy termin i miejsce: odpowiedzi od nowa, powiadomienie raz', async () => {
    await expect(alaPhone.getByRole('button', { name: 'Zmień termin lub miejsce' })).toHaveCount(0);
    await chair.getByRole('button', { name: 'Zmień termin lub miejsce' }).click();
    const form = chair.getByRole('form', { name: 'Zmiana posiedzenia' });
    await form.getByLabel('Data').fill(day(-1));
    await form.getByRole('button', { name: 'Zapisz i powiadom radnych' }).click();
    await expect(form.getByText('Ten termin już minął.')).toBeVisible();
    await form.getByLabel('Data').fill(day(12));
    await expect(form.getByRole('alert')).toHaveCount(0);
    await form.getByLabel('Godzina').fill('18:30');
    await form.getByLabel(/Miejsce/).fill('Aula');
    await chair.screenshot({ path: test.info().outputPath('01-formularz.png'), fullPage: true });
    await form.getByRole('button', { name: 'Zapisz i powiadom radnych' }).click();
    await expect(form).toHaveCount(0);
    await expect(chair.getByText('Aula')).toBeVisible();
    await expect.poll(notified).toEqual(['session_changed']);

    await alaPhone.reload();
    await expect(alaPhone.getByText(/· 18:30$/)).toBeVisible();
    await expect(alaPhone.getByText('2 bez odpowiedzi')).toBeVisible();
    await expect(alaPhone.getByRole('button', { name: 'Będę', exact: true })).toHaveAttribute('aria-pressed', 'false');
    const { data } = await db.from('sessions').select('scheduled_at').eq('id', id).single();
    expect(new Date(data!.scheduled_at).toLocaleString('sv-SE', { timeZone: 'Europe/Warsaw' })).toBe(`${day(12)} 18:30:00`);
  });

  await test.step('Porządek obrad: poprawiony tytuł, inna kolejność, numery bez dziur', async () => {
    await chair.getByRole('button', { name: 'Popraw lub przesuń punkt 2' }).click();
    await chair.getByLabel('Tytuł punktu').fill('Budżet');
    await chair.screenshot({ path: test.info().outputPath('02-punkt.png'), fullPage: true });
    await chair.getByRole('button', { name: 'Zapisz', exact: true }).click();
    await expect(chair.getByText('Budżet', { exact: true })).toBeVisible();
    await chair.getByRole('button', { name: 'Popraw lub przesuń punkt 3' }).click();
    await chair.getByRole('button', { name: 'Wyżej' }).click();
    await expect(chair.getByRole('button', { name: 'Popraw lub przesuń punkt 2' })).toHaveAttribute('aria-expanded', 'true');
    await chair.getByRole('button', { name: 'Usuń punkt 1' }).click();
    await expect(chair.getByRole('button', { name: 'Usuń punkt 3' })).toHaveCount(0);
    const order = async () => (await db.from('agenda_items').select('position, title').eq('session_id', id).order('position')).data;
    await expect.poll(order).toEqual([{ position: 1, title: 'Wolne wnioski' }, { position: 2, title: 'Budżet' }]);
  });

  await test.step('Odwołane: rada zna powód, publiczna strona tylko sam fakt', async () => {
    await chair.getByRole('button', { name: 'Odwołaj', exact: true }).click();
    await chair.getByLabel(/Powód/).fill('Awaria ogrzewania w budynku');
    await chair.getByRole('button', { name: 'Odwołaj posiedzenie' }).click();
    await expect(chair.getByText('To posiedzenie się nie odbędzie.')).toBeVisible();
    await expect(chair.getByRole('button', { name: 'Otwórz posiedzenie' })).toHaveCount(0);
    await expect.poll(notified).toEqual(['session_cancelled']);

    await alaPhone.goto(`/${SLUG}/sessions`);
    await expect(alaPhone.getByRole('link', { name: /Zimowe/ })).toContainText('Odwołane');
    await alaPhone.screenshot({ path: test.info().outputPath('03-lista.png') });
    await alaPhone.goto(link);
    await expect(alaPhone.getByText('Awaria ogrzewania w budynku')).toBeVisible();
    await expect(alaPhone.getByRole('button', { name: 'Będę', exact: true })).toHaveCount(0);
    await alaPhone.screenshot({ path: test.info().outputPath('04-telefon.png'), fullPage: true });
    const ics = await (await alaPhone.request.get(`/api/sessions/${id}/ics`)).text();
    expect(ics).toContain('STATUS:CANCELLED');
    expect(ics).not.toContain('VALARM');

    await visitor.goto(`/${SLUG}/portal`);
    await expect(visitor.getByRole('link', { name: /Zimowe/ })).toContainText('Odwołane');
    await visitor.screenshot({ path: test.info().outputPath('05-portal.png') });
    await visitor.getByRole('link', { name: /Zimowe/ }).click();
    await expect(visitor.getByText('Posiedzenie zostało odwołane.')).toBeVisible();
    expect(await visitor.content()).not.toContain('ogrzewania');
  });

  await test.step('Przywrócone i otwarte: terminu nie da się już zmienić', async () => {
    await chair.getByRole('button', { name: 'Przywróć posiedzenie' }).click();
    await expect(chair.getByText('Zaplanowane', { exact: true })).toBeVisible();
    await expect.poll(notified).toEqual(['session_changed']);
    await chair.getByRole('button', { name: 'Otwórz posiedzenie' }).click();
    await chair.waitForURL('**/live');
    await chair.goto(link);
    await expect(chair.getByText('Trwa', { exact: true })).toBeVisible();
    await expect(chair.getByRole('button', { name: 'Zmień termin lub miejsce' })).toHaveCount(0);
  });

  expect(problems).toEqual([]);
});
