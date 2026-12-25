import { createECDH, randomBytes } from 'node:crypto';
import { test, expect } from '@playwright/test';
import { BEAMER, DESKTOP, assertLocalApp, createCouncil, database, openDevice, signIn } from './setup';

// From the first sign-in to the full hall: first steps, the next sitting on the
// home screen, a nudge, the agenda from a template, the beamer before the start.
const SLUG = 'sala';

test('pierwsze kroki, najbliższe posiedzenie i sala obrad', async ({ browser, baseURL }) => {
  await assertLocalApp(baseURL!);
  const problems: string[] = [];
  const names = ['Ala Pierwsza', 'Bartek Drugi', 'Celina Trzecia', 'Darek Czwarty', 'Ela Piąta'];
  const council = await createCouncil({ slug: SLUG, short: 'RS', names, kr: false });
  const [ala, bartek] = council.councillors;
  const db = database();
  const add = async (table: string, rows: Record<string, unknown> | Record<string, unknown>[]) => {
    const { data, error } = await db.from(table).insert(rows).select('*');
    if (error) throw new Error(`${table}: ${error.message}`);
    return data as { id: string }[];
  };
  const past = (title: string, day: string) => ({ organ_id: council.organId, term_id: council.termId, title, status: 'archived',
    scheduled_at: `${day}T17:00:00Z`, opened_at: `${day}T17:00:00Z`, closed_at: `${day}T19:00:00Z` });
  const [october, november] = await add('sessions', [past('Październikowe', '2026-10-14'), { ...past('Listopadowe', '2026-11-18'), status: 'scheduled' }]);
  await add('agenda_items', [['Otwarcie', 'procedural'], ['Sprawozdanie zarządu', 'information']]
    .map(([title, item_type], i) => ({ session_id: november.id, position: i + 1, title, item_type, status: 'completed' })));
  // The agenda is locked once a sitting is over, so it closes after its items are in.
  expect((await db.from('sessions').update({ status: 'archived' }).eq('id', november.id)).error).toBeNull();
  const { error: seedError } = await db.from('attendance').insert({ session_id: october.id, mandate_id: ala.mandateId, status: 'present' });
  expect(seedError).toBeNull();
  await db.auth.admin.updateUserById(ala.id, { user_metadata: { full_name: ala.name, must_change_password: true } });
  const ecdh = createECDH('prime256v1');
  await add('push_subscriptions', { profile_id: bartek.id, endpoint: 'https://127.0.0.1:9/nobody', p256dh: ecdh.generateKeys('base64url'), auth: randomBytes(16).toString('base64url') });

  const chair = await openDevice(browser, 'przewodnicząca', problems, DESKTOP);
  const phone = await openDevice(browser, 'Ala', problems);
  const other = await openDevice(browser, 'Bartek', problems);
  const shot = (page: typeof chair, name: string, fullPage = false) => page.screenshot({ path: test.info().outputPath(`${name}.png`), fullPage });

  await test.step('Pierwsze logowanie: własne hasło, trzy ekrany, głosowanie na niby', async () => {
    await signIn(phone, ala);
    await phone.waitForURL('**/ustaw-haslo');
    const password = randomBytes(12).toString('base64url');
    await expect(async () => { // typing before hydration is lost
      await phone.locator('#new-password').fill('');
      await phone.locator('#new-password').fill(password);
      await phone.locator('#new-password-2').fill('');
      await phone.locator('#new-password-2').fill(password);
      await expect(phone.getByRole('button', { name: 'Ustaw hasło i przejdź dalej' })).toBeEnabled({ timeout: 1000 });
    }).toPass();
    await phone.getByRole('button', { name: 'Ustaw hasło i przejdź dalej' }).click();
    await phone.waitForURL(`**/${SLUG}/start`);
    await phone.getByRole('button', { name: 'Będę', exact: true }).click();
    await expect(phone.getByText('Tyle wystarczy.')).toBeVisible();
    await shot(phone, '01-krok-1');
    await phone.getByRole('button', { name: 'Dalej' }).click();
    await phone.getByRole('button', { name: 'Potwierdź obecność' }).click();
    await expect(phone.getByRole('img', { name: 'Sala: wszystkie miejsca zajęte' })).toBeVisible();
    await phone.waitForTimeout(1200); // colours run across the room
    await shot(phone, '02-krok-2');
    await phone.getByRole('button', { name: 'Dalej' }).click();
    await phone.getByRole('button', { name: 'Za', exact: true }).click();
    await expect(phone.getByText('8 za, 2 przeciw, 1 wstrz.')).toBeVisible();
    await phone.waitForTimeout(500);
    await shot(phone, '03-krok-3');
    await phone.getByRole('button', { name: 'Przejdź do aplikacji' }).click();
    await phone.waitForURL(`**/${SLUG}/sessions`);
    await expect(phone.getByRole('heading', { name: 'Posiedzenia', exact: true })).toBeVisible();
    await expect(phone.getByRole('link', { name: /Pierwsze kroki/ })).toHaveCount(0);
    expect((await db.from('ballots').select('id')).data ?? []).toHaveLength(0); // it was only pretend
  });

  await test.step('Kto ma już hasło, dostaje kartę, którą można schować na stałe', async () => {
    await Promise.all(([[chair, council.chair], [other, bartek]] as const).map(async ([page, a]) => { await signIn(page, a); await page.waitForURL(`**/${SLUG}/sessions`); }));
    await expect(other.getByRole('link', { name: /Pierwsze kroki/ })).toBeVisible();
    const saved = other.waitForResponse((r) => r.url().includes('/auth/v1/user') && r.request().method() === 'PUT');
    await other.getByRole('button', { name: 'Ukryj pierwsze kroki' }).click();
    expect((await saved).ok()).toBe(true);
    await other.reload();
    await expect(other.getByRole('heading', { name: 'Posiedzenia', exact: true })).toBeVisible();
    await expect(other.getByRole('link', { name: /Pierwsze kroki/ })).toHaveCount(0);
  });

  let id = '';
  await test.step('Nowe posiedzenie: stałe punkty albo jak ostatnio', async () => {
    const start = new Date(Date.now() + 90 * 60_000);
    const inPoland = (o: Intl.DateTimeFormatOptions, l = 'sv-SE') => start.toLocaleString(l, { timeZone: 'Europe/Warsaw', ...o });
    await chair.goto(`/${SLUG}/sessions/new`);
    const points = chair.getByRole('list', { name: 'Punkty na start' }).getByRole('listitem');
    await expect(points).toHaveCount(3);
    await chair.getByRole('radio', { name: 'Jak ostatnio' }).click();
    await expect(points).toHaveText([/Otwarcie$/, /Sprawozdanie zarządu$/]);
    await expect(chair.getByText('Z posiedzenia „Listopadowe”')).toBeVisible();
    await chair.getByRole('radio', { name: 'Stałe punkty' }).click();
    await chair.getByLabel('Nazwa').fill('Styczniowe');
    await chair.getByLabel('Data').fill(inPoland({ year: 'numeric', month: '2-digit', day: '2-digit' }));
    await chair.getByLabel('Godzina').fill(inPoland({ hour: '2-digit', minute: '2-digit' }));
    await chair.getByLabel('Miejsce').fill('Sala Senatu');
    await shot(chair, '04-nowe-posiedzenie', true);
    await chair.getByRole('button', { name: 'Utwórz posiedzenie' }).click();
    await chair.waitForURL(/\/sessions\/[0-9a-f-]{36}$/);
    id = chair.url().split('/').pop()!;
    const { data } = await db.from('agenda_items').select('title').eq('session_id', id).order('position');
    expect(data?.map((i) => i.title)).toEqual(['Otwarcie posiedzenia i stwierdzenie kworum', 'Przyjęcie protokołu z poprzedniego posiedzenia', 'Wolne wnioski']);
  });

  await test.step('Odpowiedź z ekranu głównego i szturchnięcie reszty', async () => {
    await phone.reload();
    const card = phone.getByRole('region', { name: 'Najbliższe posiedzenie' });
    await expect(card.getByRole('link', { name: /Styczniowe/ })).toContainText('Sala Senatu');
    await expect(card.getByText(/^za (1|2) godz\.$/)).toBeVisible();
    await card.getByRole('button', { name: 'Będę', exact: true }).click();
    await expect(card.getByText('1 będzie')).toBeVisible();
    await expect(card.getByRole('button', { name: /Szturchnij/ })).toHaveCount(0); // only who runs the sitting
    await shot(phone, '05-ekran-glowny', true);

    await chair.goto(`/${SLUG}/sessions`);
    await chair.getByRole('button', { name: 'Szturchnij spóźnialskich (4)' }).click();
    await expect(chair.getByText('Nikt z tych osób nie odebrał przypomnienia')).toBeVisible(); // the made-up phone doesn't answer
    expect((await db.from('push_events').select('event').eq('target_id', id)).data).toEqual([{ event: 'rsvp_nudge' }]);
    await chair.reload();
    await chair.getByRole('button', { name: 'Szturchnij spóźnialskich (4)' }).click();
    await expect(chair.getByText('Następne można wysłać po 12 godzinach.')).toBeVisible();
    await shot(chair, '06-szturchniecie');
    const refused = await phone.request.post('/api/push', { data: { event: 'rsvp_nudge', id } });
    expect(refused.ok()).toBe(false);
  });

  const projector = await openDevice(browser, 'rzutnik', problems, BEAMER);
  await test.step('Rzutnik przed startem: zegar, porządek obrad, kod QR', async () => {
    await signIn(projector, council.chair, `/${SLUG}/projector/${id}`);
    await projector.waitForURL('**/projector/**');
    await expect(projector.getByText(/^1:\d\d:\d\d$/)).toBeVisible();
    await expect(projector.getByText('Wolne wnioski')).toBeVisible();
    await expect(projector.getByRole('img', { name: 'Kod QR do posiedzenia w aplikacji' })).toBeVisible();
    await expect(projector.getByText('Brak kworum')).toHaveCount(0);
    await shot(projector, '07-rzutnik-przed');
  });

  await test.step('Sala zapełnia się na rzutniku i w telefonie', async () => {
    await chair.goto(`/${SLUG}/sessions/${id}`);
    await chair.getByRole('button', { name: 'Otwórz posiedzenie' }).click();
    await chair.waitForURL('**/live');
    await expect(projector.getByRole('img', { name: 'Sala: 0 z 5 miejsc zajętych' })).toBeVisible({ timeout: 20_000 });
    await phone.goto(`/${SLUG}/sessions/${id}/live`);
    const come = async (k: number) => {
      const { error } = await db.from('attendance').insert({ session_id: id, mandate_id: council.councillors[k].mandateId, status: 'present' });
      expect(error).toBeNull();
    };
    await come(0); await come(3);
    await expect(projector.getByRole('img', { name: 'Sala: 2 z 5 miejsc zajętych' })).toBeVisible();
    await expect(projector.getByText('Do kworum brakuje 1 osoby')).toBeVisible();
    await expect(phone.getByRole('img', { name: 'Sala: 2 z 5 miejsc zajętych' })).toBeVisible();
    await projector.waitForTimeout(1200);
    await shot(projector, '08-rzutnik-sala');
    await shot(phone, '09-telefon-sala');
    await come(1);
    await expect(projector.getByText('Za chwilę pierwsze głosowanie')).toBeVisible();
  });

  await test.step('Moja kadencja: własne liczby, bez udostępniania', async () => {
    await phone.goto(`/${SLUG}/profile`);
    const mine = phone.getByRole('region', { name: 'Moja kadencja' });
    await expect(mine.getByText('2 z 3')).toBeVisible(); // October and today
    await expect(mine.getByRole('list', { name: 'Posiedzenia po kolei' }).getByRole('listitem')).toHaveCount(3);
    await expect(mine.getByRole('button')).toHaveCount(0);
    await phone.waitForTimeout(1000);
    await shot(phone, '10-moja-kadencja');
    await chair.goto(`/${SLUG}/profile`);
    await expect(chair.getByRole('heading', { name: 'Mój profil' })).toBeVisible();
    await expect(chair.getByRole('region', { name: 'Moja kadencja' })).toHaveCount(0); // no seat, nothing to count
  });

  expect(problems).toEqual([]);
});
