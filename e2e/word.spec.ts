import { readFileSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import PizZip from 'pizzip';
import { DESKTOP, assertLocalApp, createCouncil, database, openDevice, signIn, totp } from './setup';

// Resolutions in Word: the default look, the council's own template, and files that can't be one.
const SLUG = 'word';
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

/** What a reader of the file sees, line breaks as \n. */
const text = (file: Buffer) => new PizZip(file).file('word/document.xml')!.asText()
  .replace(/<w:br\/>|<\/w:p>/g, '\n').replace(/<[^>]+>/g, '').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');

test('uchwała w szablonie Worda', async ({ browser, baseURL }) => {
  await assertLocalApp(baseURL!);
  const problems: string[] = [];
  const council = await createCouncil({ slug: SLUG, short: 'RW', names: ['Ala Pierwsza'] });
  const other = await createCouncil({ slug: `${SLUG}-obca`, short: 'RO', names: ['Obca Osoba'], kr: false });
  const db = database();
  const admin = council.kr!; // an account that has to use 2FA anyway
  await db.from('mandates').update({ role: 'admin' }).eq('id', admin.mandateId);
  const { data: s } = await db.from('sessions').insert({
    organ_id: council.organId, term_id: council.termId, title: 'Styczniowe', status: 'closed', scheduled_at: '2027-01-14T17:00:00Z',
  }).select('id').single();
  const { data: r, error } = await db.from('resolutions').insert({
    session_id: s!.id, term_id: council.termId, number: 7, signature: 'Uchwała 7/2026-2027/RW', title: 'budżetu <A & B>',
    body: '§ 1\n\nZażółć gęślą jaźń.', legal_basis: 'Na podstawie § 5', status: 'adopted',
  }).select('id').single();
  if (error) throw error;

  const page = await openDevice(browser, 'admin', problems, DESKTOP);
  const ala = await openDevice(browser, 'Ala', problems);
  const stranger = await openDevice(browser, 'obca osoba', problems);
  await Promise.all([
    (async () => {
      await signIn(page, admin);
      await page.waitForURL('**/weryfikacja');
      await page.getByRole('button', { name: 'Włącz logowanie dwuetapowe' }).click();
      await page.locator('#mfa-code').fill(totp(await page.locator('p.font-mono').innerText()));
      await page.getByRole('button', { name: 'Kod zapisany, dalej' }).click();
      await page.waitForURL(`**/${SLUG}/sessions`);
    })(),
    (async () => { await signIn(ala, council.councillors[0]); await ala.waitForURL(`**/${SLUG}/sessions`); })(),
    (async () => { await signIn(stranger, other.councillors[0]); await stranger.waitForURL(`**/${SLUG}-obca/sessions`); })(),
  ]);

  const download = async (p: Page) => {
    const wait = p.waitForEvent('download');
    await p.getByRole('link', { name: 'Word' }).click();
    const file = await wait;
    return { name: file.suggestedFilename(), body: readFileSync(await file.path()) };
  };

  await test.step('Bez własnego szablonu: wygląd domyślny', async () => {
    await ala.goto(`/${SLUG}/resolutions/${r!.id}`);
    await ala.screenshot({ path: test.info().outputPath('01-telefon.png') });
    const { name, body } = await download(ala);
    expect(name).toBe('Uchwała 7-2026-2027-RW.docx');
    expect(text(body)).toContain('w sprawie budżetu <A & B>');
    expect(text(body)).toContain('§ 1\n\nZażółć gęślą jaźń.');
    expect(text(body)).toContain('z dnia 14 stycznia 2027 r.');
  });

  await page.goto(`/${SLUG}/admin?tab=organizacja`);
  const [example] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Pobierz przykład' }).click()]);
  const original = readFileSync(await example.path());
  const changed = (from: string, to: string) => {
    const zip = new PizZip(original);
    const xml = zip.file('word/document.xml')!.asText();
    expect(xml).toContain(from);
    zip.file('word/document.xml', xml.replace(from, to));
    return zip.generate({ type: 'nodebuffer' }) as Buffer;
  };
  const upload = (buffer: Buffer) => page.getByLabel('Plik szablonu').setInputFiles({ name: 'szablon.docx', mimeType: DOCX, buffer });

  await test.step('Zły plik nie przechodzi i wiadomo dlaczego', async () => {
    const alert = page.getByRole('alert').filter({ hasText: /./ });
    await upload(Buffer.from('to nie jest Word'));
    await expect(alert.filter({ hasText: 'To nie jest dokument Worda' })).toBeVisible();
    await upload(changed('{tytul}', '{tytul'));
    await expect(alert.filter({ hasText: 'Sprawdź nawiasy' })).toBeVisible();
    await upload(changed('{tytul}', '{tytuł_uchwaly}'));
    await expect(alert.filter({ hasText: 'Nieznane pola: {tytuł_uchwaly}' })).toBeVisible();
    await expect(page.getByText('Szablon domyślny', { exact: true })).toBeVisible();
  });

  await test.step('Własny szablon, także z polem pociętym przez Worda', async () => {
    await upload(changed('w sprawie {tytul}', 'WŁASNY NAGŁÓWEK {ty</w:t></w:r><w:r><w:t>tul}'));
    await expect(page.getByText('Szablon działa.', { exact: false })).toBeVisible();
    await expect(page.getByText('Wasz szablon, wgrany', { exact: false })).toBeVisible();
    await page.getByText('Lista pól').click();
    await page.getByRole('heading', { name: 'Szablon uchwały (Word)' }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: test.info().outputPath('02-szablon.png') });
    expect(text((await download(ala)).body)).toContain('WŁASNY NAGŁÓWEK budżetu <A & B>');
  });

  await test.step('Radny nie zmieni szablonu, obca osoba nie pobierze uchwały', async () => {
    const res = await ala.request.post('/api/resolution-template', { multipart: { org: SLUG, file: { name: 'x.docx', mimeType: DOCX, buffer: original } } });
    expect(res.status()).toBe(403);
    expect((await stranger.request.get(`/api/resolutions/${r!.id}/docx`)).status()).toBe(404);
  });

  await test.step('Usunięcie przywraca wygląd domyślny', async () => {
    await page.getByRole('button', { name: 'Usuń szablon' }).click();
    await expect(page.getByText('Szablon domyślny', { exact: true })).toBeVisible();
    expect(text((await download(ala)).body)).not.toContain('WŁASNY NAGŁÓWEK');
  });

  expect(problems).toEqual([]);
});
