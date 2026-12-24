import { test, expect } from '@playwright/test';
import { DESKTOP, assertLocalApp, createCouncil, database, openDevice, signIn } from './setup';

// The protocol is composed from what the app knows about a finished sitting, plus the notes.
const SLUG = 'protokol';

test('protokół z danych posiedzenia', async ({ browser, baseURL }) => {
  await assertLocalApp(baseURL!);
  const problems: string[] = [];
  const council = await createCouncil({ slug: SLUG, short: 'RT', names: ['Ala Pierwsza', 'Bartek Drugi', 'Celina Trzecia', 'Darek Czwarty'], kr: false });
  const [ala, bartek, celina] = council.councillors;
  const db = database();
  const add = async (table: string, row: Record<string, unknown>) => {
    const { data, error } = await db.from(table).insert(row).select('id').single();
    if (error) throw new Error(`${table}: ${error.message}`);
    return data.id as string;
  };
  const run = async (query: PromiseLike<{ error: { message: string } | null }>) => {
    const { error } = await query;
    if (error) throw new Error(error.message);
  };
  // 17 December 2026, 18:00 to 19:30 in Warsaw.
  const at = (time: string) => `2026-12-17T${time}:00Z`;
  const id = await add('sessions', {
    organ_id: council.organId, term_id: council.termId, title: 'Grudniowe', status: 'in_progress', attendance_mode: 'chair',
    scheduled_at: at('17:00'), opened_at: at('17:00'), chaired_by: council.chair.id,
  });
  await run(db.from('attendance').insert([ala, bartek, celina].map((c, i) => ({ session_id: id, mandate_id: c.mandateId, status: i ? 'present' : 'late' }))));
  const item = (position: number, title: string, item_type: string, from: string, to: string) =>
    add('agenda_items', { session_id: id, position, title, item_type, status: 'completed', approval_status: 'approved', started_at: at(from), ended_at: at(to) });
  const budget = await item(1, 'Budżet', 'resolution', '17:05', '17:40');
  const delegate = await item(2, 'Delegat', 'election', '17:40', '18:20');
  const speak = (mandate: string, called: string) => run(db.from('floor_requests').insert({ session_id: id, mandate_id: mandate, kind: 'speak', status: 'done', called_at: at(called) }));
  await speak(bartek.mandateId, '17:10');
  await speak(celina.mandateId, '17:50');
  await run(db.from('floor_requests').insert({ session_id: id, mandate_id: ala.mandateId, kind: 'formal', formal_type: 'break', minutes: 10, status: 'rejected' }));

  const motion = await add('votes', { session_id: id, agenda_item_id: budget, title: 'Głosowanie: Budżet', vote_type: 'open', vote_kind: 'motion', status: 'open' });
  await run(db.from('ballots').insert([[ala, 'for'], [bartek, 'for'], [celina, 'against']].map(([c, choice]) => ({ vote_id: motion, mandate_id: (c as typeof ala).mandateId, choice }))));
  await run(db.from('votes').update({ status: 'closed', result: 'passed', votes_for: 2, votes_against: 1, votes_abstain: 0, closed_at: at('17:35'), results_announced_at: at('17:35') }).eq('id', motion));
  // The resolution comes from the trigger (migration 046).

  // One seat, a level result: nobody is elected and the protocol must say so.
  const election = await add('votes', { session_id: id, agenda_item_id: delegate, title: 'Wybory: Delegat', vote_type: 'secret', vote_kind: 'election', seats: 1, status: 'open' });
  for (const [position, name] of ['Jan', 'Anna'].entries()) {
    const candidate = await add('vote_candidates', { vote_id: election, name, position });
    await run(db.from('candidate_tallies').upsert({ candidate_id: candidate, vote_id: election, votes: 1 }));
  }
  await run(db.from('votes').update({ status: 'closed', secret_cast_count: 2, closed_at: at('18:15'), results_announced_at: at('18:15') }).eq('id', election));
  await run(db.from('sessions').update({ status: 'closed', closed_at: at('18:30') }).eq('id', id));

  const chair = await openDevice(browser, 'przewodnicząca', problems, DESKTOP);
  const phone = await openDevice(browser, 'Ala', problems);
  await Promise.all(([[chair, council.chair], [phone, ala]] as const)
    .map(async ([page, account]) => { await signIn(page, account); await page.waitForURL(`**/${SLUG}/sessions`); await page.goto(`/${SLUG}/sessions/${id}/protocol`); }));
  const text = chair.getByRole('textbox', { name: 'Treść protokołu' });
  const read = async () => {
    await chair.getByRole('tab', { name: 'Edycja' }).click();
    return text.inputValue();
  };

  await test.step('Radny czeka na protokół i niczego nie edytuje', async () => {
    await expect(phone.getByText('Protokołu jeszcze nie ma')).toBeVisible();
    await expect(phone.getByRole('button', { name: 'Złóż protokół z danych' })).toHaveCount(0);
    await expect(phone.getByLabel('Notatki: Budżet')).toHaveCount(0);
  });

  await test.step('Notatka i dane posiedzenia składają się na dokument', async () => {
    const notes = chair.getByLabel('Notatki: Budżet');
    await expect(async () => { // typing before hydration is lost
      await notes.fill('');
      await notes.fill('Omówiono wydatki na wiosnę.');
      await notes.blur();
      await expect(chair.getByText('Zapisano', { exact: true })).toBeVisible({ timeout: 2000 });
    }).toPass();
    await chair.getByRole('button', { name: 'Złóż protokół z danych' }).click();
    await expect(chair.getByRole('heading', { name: 'Grudniowe' })).toBeVisible();
    const body = await read();
    for (const line of [
      '**Prowadzący:** Olga Przewodnicząca', '**Otwarcie:** 18:00 · **Zamknięcie:** 19:30',
      'Obecnych: **3** z 4 (wymagane kworum: 3). Kworum **jest** spełnione.',
      '**Obecni (3):**\n- Ala Pierwsza\n- Bartek Drugi\n- Celina Trzecia', '**Nieobecni (1):**\n- Darek Czwarty',
      '### 1. Budżet\n**Głos zabrali:** Bartek Drugi\nOmówiono wydatki na wiosnę.',
      'Za: 2 · Przeciw: 1 · Wstrzymujące się: 0 → **PRZYJĘTO**\n- Za: Ala Pierwsza, Bartek Drugi\n- Przeciw: Celina Trzecia',
      '**Podjęto:** Uchwała 1/2026-2027/RT w sprawie Budżet',
      '### 2. Delegat\n**Głos zabrali:** Celina Trzecia', 'oddano głosów: 2', 'Remis o ostatnie miejsce: Jan, Anna.',
      '- Przerwa (10 min) — zgł. Ala Pierwsza — **odrzucony**',
    ]) expect(body).toContain(line);
    expect(body).not.toContain('wybrany/a');
  });

  await test.step('Szkicu i recenzji radny nie widzi', async () => {
    const hidden = async () => {
      await phone.reload();
      await expect(phone.getByText('Protokołu jeszcze nie ma')).toBeVisible();
      await expect(phone.getByRole('heading', { name: 'Grudniowe' })).toHaveCount(0);
    };
    await hidden();
    await chair.getByRole('radio', { name: 'W recenzji' }).click();
    await expect(chair.getByText('Rada jeszcze go nie widzi.', { exact: false })).toBeVisible();
    await chair.getByRole('button', { name: 'Zapisz protokół' }).click();
    await expect(chair.getByRole('button', { name: 'Zapisano' })).toBeVisible();
    await hidden();
  });

  await test.step('Poprawka zapisuje się, a złożenie od nowa zachowuje notatkę', async () => {
    await text.fill(`${await text.inputValue()}\n\nDopisek protokolanta.`);
    await chair.getByRole('radio', { name: 'Opublikowany' }).click();
    await chair.getByRole('button', { name: 'Zapisz protokół' }).click();
    await expect(chair.getByRole('button', { name: 'Zapisano' })).toBeVisible();
    await phone.reload();
    await expect(phone.getByText('Dopisek protokolanta.')).toBeVisible();
    await phone.screenshot({ path: test.info().outputPath('01-telefon.png'), fullPage: true });
    await phone.goto(`/${SLUG}/sessions/${id}/protocol/print`);
    await expect(phone.getByText('Opublikowany')).toBeVisible();
    await expect(phone.getByText('Dopisek protokolanta.')).toBeVisible();
    await chair.goto(`/${SLUG}/sessions/${id}/protocol/print`);
    await chair.screenshot({ path: test.info().outputPath('02-wydruk.png'), fullPage: true });

    await chair.goto(`/${SLUG}/sessions/${id}/protocol`);
    await chair.getByRole('button', { name: 'Złóż ponownie z danych' }).click();
    await expect(chair.getByText('Dopisek protokolanta.')).toHaveCount(0);
    expect(await read()).toContain('Omówiono wydatki na wiosnę.');
  });

  expect(problems).toEqual([]);
});
