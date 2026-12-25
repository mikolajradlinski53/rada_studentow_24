import { test, expect, type Page } from '@playwright/test';
import { BEAMER, DESKTOP, PHONE, assertLocalApp, createCouncil, openDevice, signIn, totp, watch } from './setup';

const SLUG = 'proba';

// A whole sitting, everyone on their own device. Same steps as docs/proba-posiedzenia.md.
const problems: string[] = [];

test('posiedzenie od zaproszenia do zamknięcia', async ({ browser, baseURL }) => {
  await assertLocalApp(baseURL!);
  const council = await createCouncil({ slug: SLUG, short: 'RP', names: ['Ala Pierwsza', 'Bartek Drugi', 'Celina Trzecia', 'Darek Czwarty', 'Ewa Piąta'] });
  const device = (who: string, viewport = PHONE) => openDevice(browser, who, problems, viewport);
  const names = council.councillors.map((c) => c.name);
  const shot = (page: Page, name: string) => page.screenshot({ path: test.info().outputPath(`${name}.png`) });

  const chair = await device('przewodnicząca', DESKTOP);
  const members = await Promise.all(names.map((n) => device(n)));
  const [ala, bartek, , , ewa] = members;
  const voters = members.slice(0, 4); // Ewa stays absent
  let kr = await device('KR');
  let sitting = '';
  let guestLink = '';

  await test.step('KR musi włączyć 2FA, a potem loguje się z kodem', async () => {
    await signIn(kr, council.kr!);
    await kr.waitForURL('**/weryfikacja');
    await kr.getByRole('button', { name: 'Włącz logowanie dwuetapowe' }).click();
    await expect(kr.getByAltText('Kod QR do zeskanowania w aplikacji z kodami')).toBeVisible();
    const secret = await kr.locator('p.font-mono').innerText();
    await shot(kr, '01-kr-wlaczanie-2fa');
    await kr.locator('#mfa-code').fill(totp(secret));
    await kr.getByRole('button', { name: 'Kod zapisany, dalej' }).click();
    await kr.waitForURL(`**/${SLUG}/sessions`);

    kr = await device('KR, drugie urządzenie');
    await signIn(kr, council.kr!);
    await kr.waitForURL('**/weryfikacja');
    await expect(kr.getByRole('heading', { name: 'Wpisz kod z aplikacji' })).toBeVisible();
    await kr.goto(`/${SLUG}/sessions`); // the password alone opens nothing
    await kr.waitForURL('**/weryfikacja');
    await kr.locator('#mfa-code').fill(totp(secret));
    await kr.waitForURL(`**/${SLUG}/sessions`);
  });

  await test.step('Logowanie przewodniczącej i radnych', async () => {
    await Promise.all([[chair, council.chair] as const, ...members.map((m, i) => [m, council.councillors[i]] as const)]
      .map(async ([page, account]) => { await signIn(page, account); await page.waitForURL(`**/${SLUG}/sessions`); }));
  });

  await test.step('Nowe posiedzenie, porządek obrad i komisja skrutacyjna', async () => {
    await chair.goto(`/${SLUG}/sessions/new`);
    await chair.getByLabel('Nazwa').fill('Posiedzenie próbne');
    await chair.getByLabel('Data').fill(new Date(Date.now() + 86_400_000).toISOString().slice(0, 10));
    await chair.getByRole('radio', { name: 'Pusty' }).click();
    await chair.getByRole('button', { name: 'Utwórz posiedzenie' }).click();
    await chair.waitForURL(/\/sessions\/[0-9a-f-]{36}$/);
    sitting = chair.url().split('/').pop()!;

    const addItem = async (title: string, kind: string, vote?: 'Jawne' | 'Tajne') => {
      await chair.getByRole('button', { name: 'Dodaj punkt' }).click();
      await chair.locator('#agenda-title').fill(title);
      await chair.getByRole('radio', { name: kind, exact: true }).click();
      if (vote) {
        await chair.getByRole('radio', { name: vote, exact: true }).last().click();
        await chair.getByLabel('Projekt uchwały').last().fill(`Rada przyjmuje: ${title}.`);
      }
      await chair.getByRole('button', { name: 'Dodaj punkt' }).click();
      await expect(chair.locator('#agenda-title')).toBeHidden();
    };
    await addItem('Otwarcie obrad', 'Informacja');
    await addItem('Budżet samorządu', 'Uchwała', 'Jawne');
    await addItem('Zmiana regulaminu', 'Uchwała', 'Tajne');

    await chair.getByLabel('Email członka komisji').fill('gosc@example.test');
    await chair.getByRole('textbox', { name: 'Imię i nazwisko' }).fill('Grażyna Gość');
    await chair.getByRole('button', { name: 'Dodaj', exact: true }).click();
    await chair.getByRole('button', { name: 'Link wejścia' }).click();
    guestLink = await chair.getByRole('textbox', { name: 'Link wejścia' }).inputValue();
    await shot(chair, '02-porzadek-i-komisja');
  });

  await test.step('Radni widzą porządek dopiero po akceptacji KR', async () => {
    await ala.goto(`/${SLUG}/sessions/${sitting}`);
    await expect(ala.getByText('Porządek obrad nie jest jeszcze ustalony')).toBeVisible();
    await kr.goto(`/${SLUG}/review`);
    const accept = kr.getByRole('button', { name: 'Akceptuj' });
    for (let left = 3; left > 0; left--) {
      await expect(accept).toHaveCount(left);
      await accept.first().click();
    }
    await expect(accept).toHaveCount(0);
    await ala.reload();
    await expect(ala.getByText('Budżet samorządu', { exact: true })).toBeVisible();
  });

  const projector = await chair.context().newPage();
  watch(projector, 'rzutnik', problems);
  const guest = await device('komisja skrutacyjna');

  await test.step('Otwarcie, rzutnik i lista obecności', async () => {
    await chair.reload();
    await chair.getByRole('button', { name: 'Otwórz posiedzenie' }).click();
    await chair.waitForURL('**/live');
    await projector.setViewportSize(BEAMER);
    await projector.goto(`/${SLUG}/projector/${sitting}`);
    await expect(projector.getByText('Brak kworum')).toBeVisible();
    await Promise.all(members.map((m) => m.goto(`/${SLUG}/sessions/${sitting}/live`)));

    for (const n of names.slice(0, 4)) {
      const present = chair.getByRole('radiogroup', { name: `Status: ${n}` }).getByRole('radio', { name: 'Obecny', exact: true });
      await present.click();
      await expect(present).toBeChecked();
    }
    await expect(projector.getByText('Kworum', { exact: true })).toBeVisible();
    await expect(projector.getByText('4 / 5')).toBeVisible();
    await Promise.all(voters.map((m) => expect(m.getByText('Jesteś obecny/a')).toBeVisible()));
    await expect(ewa.getByText('Obecność potwierdza prowadzący.')).toBeVisible();
  });

  await test.step('Gość komisji wchodzi jednorazowym linkiem', async () => {
    await guest.goto(guestLink);
    await guest.getByRole('button', { name: 'Wejdź' }).click();
    await guest.waitForURL(`**/${SLUG}/komisja/${sitting}`);
    await expect(guest.getByText('Nic do ogłoszenia.', { exact: false })).toBeVisible();
    const thief = await device('drugie użycie linku');
    await thief.goto(guestLink);
    await thief.getByRole('button', { name: 'Wejdź' }).click();
    await expect(thief.getByText('Link wygasł albo był już użyty.', { exact: false })).toBeVisible();
  });

  await test.step('Dyskusja: głos z telefonu na rzutnik', async () => {
    await bartek.getByRole('button', { name: 'Zabierz głos' }).click();
    await chair.getByRole('button', { name: 'Udziel głosu' }).click();
    await expect(projector.getByText('Głos ma', { exact: true })).toBeVisible();
    await expect(projector.getByText(names[1])).toBeVisible();
    await shot(projector, '03-rzutnik-glos-ma');
    await chair.getByRole('button', { name: 'Zakończ', exact: true }).click();
    await expect(projector.getByText('Głos ma', { exact: true })).toBeHidden();
  });

  const cast = async (page: Page, choice: string) => {
    await page.getByRole('button', { name: choice, exact: true }).click();
    await page.getByRole('button', { name: 'Potwierdzam' }).click();
    await expect(page.getByText('Głos oddany')).toBeVisible();
  };
  const announce = async (result: string) => {
    await expect(guest.getByText('Do ogłoszenia', { exact: true })).toBeVisible();
    await expect(guest.getByText(result, { exact: true }).first()).toBeVisible();
    await guest.getByRole('button', { name: 'Ogłoś wyniki' }).click();
    await expect(guest.getByText('Do ogłoszenia', { exact: true })).toBeHidden();
  };

  await test.step('Głosowanie jawne: 2 za, 1 przeciw, 1 wstrzymany', async () => {
    await chair.getByRole('button', { name: 'Głosuj jawnie' }).click();
    await expect(ewa.getByText('Potwierdź obecność, aby głosować.')).toBeVisible();
    await expect(ewa.getByRole('button', { name: 'ZA', exact: true })).toHaveCount(0);
    await shot(ala, '04-telefon-glosowanie');
    await Promise.all(['ZA', 'ZA', 'PRZECIW', 'WSTRZYMUJĘ SIĘ'].map((c, i) => cast(voters[i], c)));
    await expect(projector.getByText('oddanych głosów z 4 obecnych')).toBeVisible();
    await expect(chair.getByText('Wszyscy obecni zagłosowali')).toBeVisible();
    await shot(projector, '05-rzutnik-glosowanie');

    await chair.getByRole('button', { name: 'Zakończ głosowanie' }).click();
    await expect(projector.getByText('Wyniki ogłosi Komisja Skrutacyjna')).toBeVisible();
    await expect(projector.getByText('Przyjęto', { exact: true })).toHaveCount(0);
    await expect(guest.getByText('Oddano głosów: 4.', { exact: false })).toBeVisible();
    await shot(guest, '06-komisja-wynik');
    await announce('Przyjęto');

    await expect(projector.getByText('Przyjęto', { exact: true })).toBeVisible();
    await expect(projector.getByRole('listitem').filter({ hasText: names[2] })).toBeVisible();
    await expect(projector.getByRole('img', { name: 'Głosy na sali' })).toBeVisible();
    await expect(ala.getByText('Kto jak głosował').first()).toBeVisible();
    await shot(projector, '07-rzutnik-wynik-jawny');
  });

  await test.step('Głosowanie tajne: remis i głos rozstrzygający', async () => {
    await chair.getByRole('button', { name: 'Głosuj tajnie' }).click();
    await Promise.all(voters.map((m) => expect(m.getByRole('heading', { name: 'Głosowanie tajne' })).toBeVisible()));
    await Promise.all(['ZA', 'ZA', 'PRZECIW', 'PRZECIW'].map((c, i) => cast(voters[i], c)));
    await expect(chair.getByText('Wszyscy obecni zagłosowali')).toBeVisible();
    await chair.getByRole('button', { name: 'Zakończ głosowanie' }).click();
    await announce('Remis');
    await expect(projector.getByText('Remis', { exact: true })).toBeVisible();
    await chair.getByRole('button', { name: 'ZA', exact: true }).click();
    await expect(projector.getByText('Przyjęto', { exact: true })).toBeVisible();
    await expect(projector.getByText('Remis rozstrzygnął głos przewodniczącego: za')).toBeVisible();
    for (const n of names) await expect(projector.getByText(n)).toHaveCount(0); // nobody's vote is shown
    await expect(projector.getByRole('img', { name: 'Głosy na sali' })).toHaveCount(0);
    await shot(projector, '08-rzutnik-wynik-tajny');
  });

  await test.step('Transmisja bez logowania', async () => {
    await chair.getByRole('button', { name: 'Ustaw transmisję' }).click();
    await chair.getByPlaceholder('https://youtube.com/watch?v=', { exact: false }).fill('https://www.youtube.com/watch?v=aaaaaaaaaaa');
    await chair.getByRole('button', { name: 'Zapisz', exact: true }).click();
    await expect(ala.locator('iframe[title="Transmisja"]')).toBeVisible();
    const viewer = await device('widz', DESKTOP);
    await viewer.goto(`/${SLUG}/transmisja/${sitting}`);
    await expect(viewer.getByRole('heading', { name: 'Posiedzenie próbne' })).toBeVisible();
    await expect(viewer.locator('iframe[title="Transmisja"]')).toHaveAttribute('src', /embed\/aaaaaaaaaaa/);
    await expect(viewer.frameLocator('iframe[title="Transmisja"]').getByText('film')).toBeVisible(); // CSP lets it load
    await shot(viewer, '09-transmisja');
    await viewer.goto(`/${SLUG}/sessions`);
    await viewer.waitForURL((u) => u.pathname === '/login' && u.searchParams.get('next') === `/${SLUG}/sessions`);
  });

  await test.step('Zamknięcie i uchwały', async () => {
    await chair.getByRole('button', { name: 'Zamknij posiedzenie' }).click();
    await expect(chair.getByRole('button', { name: 'Zamknij posiedzenie' })).toBeHidden();
    await expect(ala.getByText('Posiedzenie zakończone')).toBeVisible();
    await expect(projector.getByText('Zakończone', { exact: true })).toBeVisible();
    await expect(guest.getByText('Dostęp komisji wygasł')).toBeVisible({ timeout: 40_000 });
    await chair.goto(`/${SLUG}/sessions/${sitting}`);
    await expect(chair.getByText('Protokół w przygotowaniu')).toBeVisible();
    await expect(chair.getByText('Uchwała 1/2026-2027/RP')).toBeVisible();
    await expect(chair.getByText('Uchwała 2/2026-2027/RP')).toBeVisible();
    await shot(chair, '10-po-posiedzeniu');
  });

  expect(problems).toEqual([]);
});
