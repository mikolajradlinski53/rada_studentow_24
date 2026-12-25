import { test, expect } from '@playwright/test';
import { DESKTOP, assertLocalApp, createCouncil, database, openDevice, signIn, totp } from './setup';

// A new council takes over: some people go on, the rest lose access, unfinished work passes on.
const SLUG = 'kadencja';

test('nowa kadencja', async ({ browser, baseURL }) => {
  await assertLocalApp(baseURL!);
  const problems: string[] = [];
  const council = await createCouncil({ slug: SLUG, short: 'RK', names: ['Ala Pierwsza', 'Bartek Drugi', 'Celina Trzecia'], kr: false });
  const [ala, bartek] = council.councillors;
  const db = database();
  const add = async (table: string, row: Record<string, unknown>) => {
    const { data, error } = await db.from(table).insert(row).select('id').single();
    if (error) throw new Error(`${table}: ${error.message}`);
    return data.id as string;
  };
  const ok = async (q: PromiseLike<{ error: unknown }>) => expect((await q).error).toBeNull();
  const days = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();
  const sitting = { organ_id: council.organId, term_id: council.termId };
  const past = await add('sessions', { ...sitting, title: 'Ostatnie posiedzenie', status: 'protocol_pending', scheduled_at: days(-7), opened_at: days(-7), closed_at: days(-7) });
  const live = await add('sessions', { ...sitting, title: 'Jeszcze trwa', status: 'in_progress', scheduled_at: days(0), opened_at: days(0) });
  const coming = await add('sessions', { ...sitting, title: 'Inauguracja', status: 'scheduled', scheduled_at: days(9), location: 'Aula' });
  await add('attendance', { session_id: past, mandate_id: bartek.mandateId, status: 'present' });
  await add('protocols', { session_id: past, body: '# Protokół\n\nSzkic do dokończenia.', status: 'draft' });
  await add('resolutions', { session_id: past, term_id: council.termId, number: 1, signature: 'Uchwała 1/2026-2027/RK', title: 'Budżet', status: 'adopted' });
  await add('tasks', { term_id: council.termId, title: 'Zadanie Ali', assignee_mandate_id: ala.mandateId });
  await add('tasks', { term_id: council.termId, title: 'Zadanie Bartka', assignee_mandate_id: bartek.mandateId });
  await ok(db.from('session_rsvps').insert({ session_id: coming, mandate_id: ala.mandateId, status: 'yes' }));
  await ok(db.from('mandates').update({ role: 'admin' }).eq('id', council.chair.mandateId));

  const admin = await openDevice(browser, 'admin', problems);
  const alaPhone = await openDevice(browser, 'Ala', problems);
  const bartekPhone = await openDevice(browser, 'Bartek', problems, DESKTOP);
  await Promise.all([
    (async () => {
      await signIn(admin, council.chair);
      await admin.waitForURL('**/weryfikacja');
      await admin.getByRole('button', { name: 'Włącz logowanie dwuetapowe' }).click();
      await admin.locator('#mfa-code').fill(totp(await admin.locator('p.font-mono').innerText()));
      await admin.getByRole('button', { name: 'Kod zapisany, dalej' }).click();
      await admin.waitForURL(`**/${SLUG}/sessions`);
    })(),
    ...([[alaPhone, ala], [bartekPhone, bartek]] as const).map(async ([page, who]) => {
      await signIn(page, who);
      await page.waitForURL(`**/${SLUG}/sessions`);
    }),
  ]);

  await test.step('Radny nie ma tej strony, a w trakcie posiedzenia nie ma jej i admin', async () => {
    await alaPhone.goto(`/${SLUG}/admin/kadencja`); // streamed, so the status is 200
    await expect(alaPhone.getByRole('heading', { name: 'Nie ma takiej strony' })).toBeVisible();
    await expect(alaPhone.getByRole('heading', { name: 'Nowa kadencja' })).toHaveCount(0);
    await admin.goto(`/${SLUG}/admin?tab=organizacja`);
    await admin.getByRole('link', { name: 'Zacznij nową kadencję' }).click();
    await expect(admin.getByText('Jeszcze trwa')).toBeVisible();
    await expect(admin.getByRole('button', { name: /Zacznij kadencję/ })).toHaveCount(0);
    await ok(db.from('sessions').update({ status: 'closed', closed_at: days(0) }).eq('id', live));
  });

  await test.step('Admin wybiera, kto przechodzi, i zaczyna kadencję', async () => {
    await admin.reload();
    await expect(admin.getByLabel('Oznaczenie')).toHaveValue('2027-2028');
    await expect(admin.getByLabel('Od', { exact: true })).toHaveValue('2027-10-01');
    await expect(admin.getByLabel('Do', { exact: true })).toHaveValue('2028-09-30');
    const row = admin.getByRole('checkbox', { name: /Ala Pierwsza/ });
    await expect(async () => { // clicking before hydration is lost
      if (await row.getAttribute('aria-checked') === 'false') await row.click();
      await expect(row).toHaveAttribute('aria-checked', 'true', { timeout: 1000 });
    }).toPass();
    await expect(admin.getByRole('checkbox', { name: /Bartek Drugi/ })).toHaveAttribute('aria-checked', 'false');
    await expect(admin.getByRole('checkbox', { name: /\(Ty\)/ })).toBeDisabled();
    await expect(admin.getByText('Kto przechodzi (2 z 4)')).toBeVisible();
    await admin.screenshot({ path: test.info().outputPath('01-formularz.png'), fullPage: true });

    await admin.getByLabel('Oznaczenie').fill('2026-2027'); // would repeat the signatures
    await admin.getByRole('button', { name: /Zacznij kadencję/ }).click();
    await expect(admin.getByText('Taka kadencja już była.', { exact: false })).toBeVisible();
    await admin.getByLabel('Oznaczenie').fill('2027-2028');
    await admin.getByLabel('Liczba miejsc w składzie').fill('7');
    await admin.getByRole('button', { name: 'Zacznij kadencję 2027-2028' }).click();
    await admin.waitForURL(`**/${SLUG}/admin`);
    await expect(admin.getByText('Ala Pierwsza')).toBeVisible();
    await expect(admin.getByText('Bartek Drugi')).toHaveCount(0);
  });

  await test.step('Kto nie przeszedł, nie ma już dostępu', async () => {
    await bartekPhone.goto(`/${SLUG}/sessions/${past}`);
    await expect(bartekPhone.getByRole('heading', { name: 'Nie ma takiej strony' })).toBeVisible();
    await bartekPhone.goto('/');
    await bartekPhone.waitForURL('**/brak-dostepu');
  });

  await test.step('Posiedzenie i sprawy przeszły dalej, stary protokół można dokończyć', async () => {
    await alaPhone.goto(`/${SLUG}/sessions/${coming}`);
    await expect(alaPhone.getByRole('heading', { name: 'Inauguracja' })).toBeVisible();
    await alaPhone.getByRole('button', { name: 'Będę', exact: true }).click();
    await expect.poll(async () => (await db.from('session_rsvps').select('mandate_id').eq('session_id', coming)).data?.length).toBe(1);
    await alaPhone.screenshot({ path: test.info().outputPath('02-inauguracja.png'), fullPage: true });

    await admin.goto(`/${SLUG}/tasks`);
    await expect(admin.getByRole('listitem').filter({ hasText: 'Zadanie Ali' })).toContainText(ala.name);
    await expect(admin.getByRole('listitem').filter({ hasText: 'Zadanie Bartka' })).not.toContainText(bartek.name);
    await admin.goto(`/${SLUG}/sessions/${past}/protocol`);
    await expect(admin.getByText('Szkic do dokończenia.').first()).toBeVisible();
    await admin.screenshot({ path: test.info().outputPath('03-stary-protokol.png'), fullPage: true });
  });

  await test.step('Stare uchwały i frekwencja są pod przełącznikiem', async () => {
    await alaPhone.goto(`/${SLUG}/resolutions`);
    await expect(alaPhone.getByText('Brak uchwał')).toBeVisible();
    await alaPhone.getByRole('link', { name: '2026-2027' }).click();
    await expect(alaPhone.getByText('Uchwała 1/2026-2027/RK')).toBeVisible();
    await alaPhone.screenshot({ path: test.info().outputPath('04-uchwaly.png') });
    await alaPhone.goto(`/${SLUG}/stats?kadencja=${council.termId}`);
    await expect(alaPhone.getByText('Bartek Drugi')).toBeVisible();
    await alaPhone.screenshot({ path: test.info().outputPath('05-frekwencja.png') });
  });

  expect(problems).toEqual([]);
});
