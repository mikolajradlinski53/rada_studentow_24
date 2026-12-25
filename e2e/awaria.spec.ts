import { test, expect, type Page, type WebSocketRoute } from '@playwright/test';
import { BEAMER, DESKTOP, assertLocalApp, createCouncil, database, openDevice, signIn } from './setup';

// The bad day in the room: 20 phones at once, some lose the network mid-vote.
const SLUG = 'awaria';
const names = Array.from({ length: 20 }, (_, i) => `Osoba ${String(i + 1).padStart(2, '0')}`);

/** Cuts a page off: HTTP fails and the live socket drops, as when a phone loses wi-fi. */
async function network(page: Page) {
  let down = false;
  const sockets = new Set<WebSocketRoute>();
  await page.routeWebSocket(/\/realtime\//, (ws) => {
    if (down) { void ws.close(); return; }
    ws.connectToServer();
    sockets.add(ws);
  });
  return {
    async off() { down = true; await page.context().setOffline(true); for (const s of sockets) await s.close(); sockets.clear(); },
    async on() { down = false; await page.context().setOffline(false); },
  };
}

test('20 telefonów i zrywająca się sieć', async ({ browser, baseURL }) => {
  await assertLocalApp(baseURL!);
  const problems: string[] = [];
  const council = await createCouncil({ slug: SLUG, short: 'RA', names, kr: false });
  const db = database();

  // The sitting is already under way, everyone is present.
  const { data: sitting, error } = await db.from('sessions').insert({
    organ_id: council.organId, term_id: council.termId, title: 'Trudny dzień', status: 'in_progress', attendance_mode: 'chair',
    scheduled_at: new Date().toISOString(), opened_at: new Date().toISOString(), chaired_by: council.chair.id,
  }).select('id').single();
  if (error) throw error;
  const id = sitting.id as string;
  for (const [table, rows] of [
    ['agenda_items', [{ session_id: id, position: 1, title: 'Budżet', item_type: 'resolution', vote_type: 'open' }]],
    ['attendance', council.councillors.map((c) => ({ session_id: id, mandate_id: c.mandateId, status: 'present' }))],
  ] as const) {
    const res = await db.from(table).insert(rows as never);
    if (res.error) throw res.error;
  }

  const chair = await openDevice(browser, 'przewodnicząca', problems, DESKTOP);
  await signIn(chair, council.chair);
  await chair.waitForURL(`**/${SLUG}/sessions`);
  await chair.goto(`/${SLUG}/sessions/${id}/live`);
  // Its own computer: losing the network there must not cut off the chair.
  const projector = await openDevice(browser, 'rzutnik', problems, BEAMER);
  const projectorNet = await network(projector);
  await signIn(projector, council.chair);
  await projector.waitForURL(`**/${SLUG}/sessions`);
  await projector.goto(`/${SLUG}/projector/${id}`);

  const phones = await Promise.all(council.councillors.map(async (c) => {
    const page = await openDevice(browser, c.name, problems);
    const net = await network(page);
    await signIn(page, c);
    await page.waitForURL(`**/${SLUG}/sessions`, { timeout: 60_000 });
    await page.goto(`/${SLUG}/sessions/${id}/live`);
    await expect(page.getByText('Jesteś obecny/a')).toBeVisible({ timeout: 60_000 });
    return { page, net };
  }));
  const yes = (p: Page) => p.getByRole('button', { name: 'ZA', exact: true });
  const done = (p: Page) => p.getByText('Głos oddany');
  const lost = phones.slice(17);

  await test.step('Otwarcie głosowania dociera do wszystkich telefonów z siecią', async () => {
    await Promise.all(lost.map((p) => p.net.off()));
    const started = Date.now();
    await chair.getByRole('button', { name: 'Głosuj jawnie' }).click();
    const times = await Promise.all(phones.slice(0, 17).map(async (p) => { await expect(yes(p.page)).toBeVisible(); return Date.now() - started; }));
    console.log(`Głosowanie widoczne na 17 telefonach po ${Math.min(...times)}-${Math.max(...times)} ms`);
  });

  await test.step('Telefon po powrocie sieci sam pokazuje głosowanie', async () => {
    for (const p of lost) await expect(yes(p.page)).toHaveCount(0);
    await Promise.all(lost.map((p) => p.net.on()));
    await Promise.all(lost.map((p) => expect(yes(p.page)).toBeVisible({ timeout: 30_000 })));
  });

  await test.step('Głos oddany bez sieci czeka i wysyła się sam', async () => {
    const { page, net } = phones[16];
    await yes(page).click();
    await net.off();
    await page.getByRole('button', { name: 'Potwierdzam' }).click();
    await expect(page.getByText('Głos czeka na sieć')).toBeVisible();
    await expect(yes(page)).toHaveCount(0);
    await expect(done(page)).toHaveCount(0);
    await page.screenshot({ path: test.info().outputPath('glos-czeka.png') });
    await net.on();
    await expect(done(page)).toBeVisible({ timeout: 30_000 }); // nobody touches the phone
  });

  await test.step('Głos dotarł, ale odpowiedź zginęła: telefon wie, że zagłosował', async () => {
    const { page } = phones[15];
    await page.route('**/rpc/cast_ballot', async (r) => { await r.fetch(); await r.abort(); }, { times: 1 });
    await yes(page).click();
    await page.getByRole('button', { name: 'Potwierdzam' }).click();
    await expect(done(page)).toBeVisible({ timeout: 30_000 });
    await expect(yes(page)).toHaveCount(0);
  });

  await test.step('Reszta głosuje jednocześnie, odświeżenie nie daje drugiego głosu', async () => {
    const rest = phones.filter((_, i) => i !== 15 && i !== 16);
    await Promise.all(rest.map(async ({ page }, i) => {
      await page.getByRole('button', { name: i < 5 ? 'PRZECIW' : 'ZA', exact: true }).click();
      await page.getByRole('button', { name: 'Potwierdzam' }).click();
      await expect(done(page)).toBeVisible({ timeout: 30_000 });
    }));
    await expect(chair.getByText('Wszyscy obecni zagłosowali')).toBeVisible();
    await phones[0].page.reload();
    await expect(done(phones[0].page)).toBeVisible();
    await expect(yes(phones[0].page)).toHaveCount(0);
    // The log says who voted, never how.
    const { data: open } = await db.from('votes').select('id').eq('session_id', id).single();
    const logged = async () => (await db.from('audit_log').select('id', { count: 'exact', head: true }).eq('action', 'ballot.cast').eq('target_id', open!.id)).count;
    await expect.poll(logged).toBe(20);
  });

  await test.step('Rzutnik bez sieci w chwili zamknięcia sam pokazuje wynik', async () => {
    await projectorNet.off();
    await chair.getByRole('button', { name: 'Zakończ głosowanie' }).click();
    await expect(chair.getByText('Kto jak głosował').first()).toBeVisible();
    await expect(projector.getByText('Przyjęto', { exact: true })).toHaveCount(0);
    await projectorNet.on();
    await expect(projector.getByText('Przyjęto', { exact: true })).toBeVisible({ timeout: 30_000 });
  });

  // What counts in the end: every person once.
  const { data: vote } = await db.from('votes').select('id, votes_for, votes_against, result').eq('session_id', id).single();
  const { count } = await db.from('ballots').select('id', { count: 'exact', head: true }).eq('vote_id', vote!.id);
  expect({ ...vote, id: undefined, count }).toEqual({ id: undefined, votes_for: 15, votes_against: 5, result: 'passed', count: 20 });

  await test.step('Baza chwilowo nie odpowiada: komunikat zamiast pustej strony', async () => {
    const { page } = phones[0];
    await page.route('**/rest/v1/**', (r) => r.abort());
    await page.reload();
    await expect(page.getByText('Brak połączenia')).toBeVisible({ timeout: 30_000 });
    await page.screenshot({ path: test.info().outputPath('brak-polaczenia.png') });
    await page.unroute('**/rest/v1/**');
    await expect(page.getByText('Jesteś obecny/a')).toBeVisible({ timeout: 30_000 }); // on its own
    await expect(page.getByText('Brak połączenia')).toHaveCount(0);
  });

  await test.step('Głosy w chwili zamykania: przyjęty głos zawsze jest w wyniku', async () => {
    const added = await db.from('agenda_items').insert({ session_id: id, position: 2, title: 'Regulamin', item_type: 'resolution', vote_type: 'open' });
    expect(added.error).toBeNull();
    // The first item has its result: vote on the new one.
    await chair.getByText('Regulamin').first().waitFor();
    await chair.getByRole('button', { name: 'Głosuj jawnie' }).last().click();
    await Promise.all(phones.map(({ page }) => yes(page).click({ timeout: 30_000 })));
    const cut = phones[19];
    await cut.net.off(); // its ballot will come too late
    await cut.page.getByRole('button', { name: 'Potwierdzam' }).click();
    await expect(cut.page.getByText('Głos czeka na sieć')).toBeVisible();
    await Promise.all([
      ...phones.slice(0, 19).map(({ page }) => page.getByRole('button', { name: 'Potwierdzam' }).click().catch(() => {})), // may close first
      chair.getByRole('button', { name: 'Zakończ głosowanie' }).click(),
    ]);
    const second = async () => (await db.from('votes').select('id, status, votes_for, secret_cast_count').eq('session_id', id).neq('id', vote!.id).single()).data!;
    await expect.poll(async () => (await second()).status).toBe('closed');
    await chair.waitForTimeout(2000); // late requests are refused, not counted
    const v = await second();
    const cast = await db.from('ballots').select('id', { count: 'exact', head: true }).eq('vote_id', v.id);
    console.log(`Głosy przyjęte przed zamknięciem: ${cast.count} z 20`);
    expect(v.votes_for).toBe(cast.count);
    expect(v.secret_cast_count).toBe(cast.count);
    await cut.net.on();
    await expect(cut.page.getByText('Twój głos nie dotarł na czas')).toBeVisible({ timeout: 30_000 });
    await expect(yes(cut.page)).toHaveCount(0, { timeout: 1 }); // at once, not after the next refresh
    await cut.page.waitForTimeout(600); // the notice has slid in
    await cut.page.screenshot({ path: test.info().outputPath('glos-za-pozno.png') });
    expect((await db.from('ballots').select('id').eq('vote_id', v.id).eq('mandate_id', council.councillors[19].mandateId)).data).toEqual([]);
  });

  const expected = ['Głosowanie zostało już zamknięte'];
  expect(problems.filter((x) => !expected.some((e) => x.includes(e)))).toEqual([]);
});
