import { test, expect } from '@playwright/test';
import { DESKTOP, assertLocalApp, createCouncil, database, openDevice, signIn, totp } from './setup';

// The public page: nothing until the admin turns it on, then only what was turned on.
const SLUG = 'portal-proba';

test('publiczna strona rady', async ({ browser, baseURL }) => {
  await assertLocalApp(baseURL!);
  const problems: string[] = [];
  const council = await createCouncil({ slug: SLUG, short: 'RP', names: ['Ala Pierwsza', 'Bartek Drugi'], kr: false });
  const db = database();
  const add = async (table: string, row: Record<string, unknown>) => {
    const { data, error } = await db.from(table).insert(row).select('id').single();
    if (error) throw new Error(`${table}: ${error.message}`);
    return data.id as string;
  };
  const sitting = { organ_id: council.organId, term_id: council.termId };
  const days = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();
  const past = await add('sessions', { ...sitting, title: 'Listopadowe', status: 'scheduled', scheduled_at: days(-20), location: 'Sala 1' });
  await add('sessions', { ...sitting, title: 'Styczniowe', status: 'scheduled', scheduled_at: days(10), mode: 'remote', location: 'https://spotkanie.example/tajne' });
  await add('sessions', { ...sitting, title: 'Szkic posiedzenia', status: 'draft', scheduled_at: days(20) });
  const item = await add('agenda_items', { session_id: past, position: 1, title: 'Budżet', item_type: 'resolution', approval_status: 'approved' });
  await add('votes', {
    session_id: past, agenda_item_id: item, title: 'Głosowanie: Budżet', vote_type: 'open', vote_kind: 'motion', status: 'closed', result: 'rejected',
    votes_for: 0, votes_against: 2, closed_at: days(-20), results_announced_at: days(-20),
  });
  await add('protocols', { session_id: past, body: '# Protokół\n\nTreść protokołu listopadowego.', status: 'published' });
  await db.from('sessions').update({ status: 'closed' }).eq('id', past); // the agenda locks with it
  const { error } = await db.from('mandates').update({ role: 'admin' }).eq('id', council.chair.mandateId);
  expect(error).toBeNull();
  await db.from('organizations').update({ portal_sections: [] }).eq('slug', SLUG);

  const visitor = await openDevice(browser, 'student', problems); // never signs in
  await test.step('Dopóki admin nic nie włączy, strony nie ma', async () => {
    expect((await visitor.goto(`/${SLUG}/portal`))?.status()).toBe(404);
    expect((await visitor.goto(`/${SLUG}/portal/${past}`))?.status()).toBe(404);
  });

  const admin = await openDevice(browser, 'admin', problems, DESKTOP);
  await test.step('Admin włącza posiedzenia, bez składu i protokołów', async () => {
    await signIn(admin, council.chair);
    await admin.waitForURL('**/weryfikacja');
    await admin.getByRole('button', { name: 'Włącz logowanie dwuetapowe' }).click();
    await admin.locator('#mfa-code').fill(totp(await admin.locator('p.font-mono').innerText()));
    await admin.getByRole('button', { name: 'Kod zapisany, dalej' }).click();
    await admin.waitForURL(`**/${SLUG}/sessions`);
    await admin.goto(`/${SLUG}/admin?tab=organizacja`);
    await expect(admin.getByRole('switch', { name: 'Protokoły' })).toBeDisabled();
    await expect(async () => { // clicking before hydration is lost
      const on = admin.getByRole('switch', { name: 'Posiedzenia' }).last();
      if (await on.getAttribute('aria-checked') === 'false') await on.click();
      await expect(on).toHaveAttribute('aria-checked', 'true', { timeout: 1000 });
    }).toPass();
    await admin.getByRole('button', { name: 'Zapisz stronę' }).click();
    await expect(admin.getByRole('link', { name: 'Otwórz stronę rady' })).toBeVisible();
    await admin.getByRole('heading', { name: 'Publiczna strona rady' }).scrollIntoViewIfNeeded();
    await admin.screenshot({ path: test.info().outputPath('01-ustawienia.png') });
  });

  await test.step('Student widzi terminy i wyniki, a nie szkice, linki i nazwiska', async () => {
    await visitor.goto(`/${SLUG}/portal`);
    await expect(visitor.getByText('Styczniowe')).toBeVisible();
    await expect(visitor.getByText('Szkic posiedzenia')).toHaveCount(0);
    await expect(visitor.getByText('Skład rady')).toHaveCount(0);
    expect(await visitor.content()).not.toContain('spotkanie.example');
    await visitor.getByRole('link', { name: /Listopadowe/ }).click();
    await expect(visitor.getByText('Sala 1')).toBeVisible();
    await expect(visitor.getByText('za 0 · przeciw 2 · wstrzymało się 0')).toBeVisible();
    await expect(visitor.getByText('Treść protokołu listopadowego.')).toHaveCount(0);
  });

  await test.step('Po włączeniu reszty są też skład i protokół', async () => {
    await admin.getByRole('switch', { name: 'Skład rady' }).click();
    await admin.getByRole('switch', { name: 'Protokoły' }).click();
    await admin.getByRole('button', { name: 'Zapisz stronę' }).click();
    await expect(admin.getByRole('button', { name: 'Zapisano' }).last()).toBeVisible();
    await visitor.reload();
    await expect(visitor.getByText('Treść protokołu listopadowego.')).toBeVisible();
    await visitor.screenshot({ path: test.info().outputPath('02-posiedzenie.png'), fullPage: true });
    await visitor.getByRole('link', { name: 'Strona rady' }).click();
    await expect(visitor.getByText('Ala Pierwsza')).toBeVisible();
    expect(await visitor.content()).not.toContain('@example.test');
    await visitor.screenshot({ path: test.info().outputPath('03-strona.png'), fullPage: true });
  });

  expect(problems).toEqual([]);
});
