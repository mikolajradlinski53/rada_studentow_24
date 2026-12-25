import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import PizZip from 'pizzip';
import { DESKTOP, assertLocalApp, createCouncil, database, openDevice, signIn } from './setup';

// The term in numbers (a picture) and in files (a ZIP).
const SLUG = 'teczka';

test('grafika i teczka kadencji', async ({ browser, baseURL }) => {
  await assertLocalApp(baseURL!);
  const problems: string[] = [];
  const council = await createCouncil({ slug: SLUG, short: 'RT', names: ['Ala Pierwsza', 'Bartek Drugi'], kr: false });
  const db = database();
  const add = async (table: string, row: Record<string, unknown>) => {
    const { data, error } = await db.from(table).insert(row).select('id').single();
    if (error) throw new Error(`${table}: ${error.message}`);
    return data.id as string;
  };
  const sitting = (title: string, day: string, minutes: number, extra = {}) => {
    const from = new Date(`${day}T17:00:00Z`);
    return add('sessions', { organ_id: council.organId, term_id: council.termId, title, status: 'archived', scheduled_at: from.toISOString(),
      opened_at: from.toISOString(), closed_at: new Date(from.getTime() + minutes * 60_000).toISOString(), ...extra });
  };
  const first = await sitting('Październikowe', '2026-10-14', 252);
  const second = await sitting('Listopadowe', '2026-11-18', 95);
  await sitting('Na niby', '2026-11-20', 600, { trial_seats: 2 });
  const [ala, bartek] = council.councillors;
  const { error } = await db.from('attendance').insert([
    { session_id: first, mandate_id: ala.mandateId, status: 'present' }, { session_id: first, mandate_id: bartek.mandateId, status: 'late' },
    { session_id: second, mandate_id: ala.mandateId, status: 'present' },
  ]);
  expect(error).toBeNull();
  for (let n = 1; n <= 5; n++) {
    await add('resolutions', { session_id: n < 4 ? first : second, term_id: council.termId, number: n, signature: `Uchwała ${n}/2026-2027/RT`, title: `sprawy ${n}`,
      body: '§ 1\n\nZażółć gęślą jaźń.', status: n === 5 ? 'draft' : 'published' });
  }
  await add('protocols', { session_id: first, body: '# Protokół\n## Październikowe\n\n**Obecni (2):**\n- Ala Pierwsza\n- Bartek <Drugi>', status: 'published' });

  const chair = await openDevice(browser, 'przewodnicząca', problems, DESKTOP);
  const phone = await openDevice(browser, 'Ala', problems);
  await Promise.all(([[chair, council.chair], [phone, ala]] as const).map(async ([page, a]) => { await signIn(page, a); await page.waitForURL(`**/${SLUG}/sessions`); }));

  await test.step('Grafika: liczby bez próbnego posiedzenia', async () => {
    await phone.goto(`/${SLUG}/stats`);
    await phone.getByRole('link', { name: 'Podsumowanie' }).click();
    const picture = phone.getByRole('img', { name: /Rada Próbna, kadencja 2026-2027/ });
    await expect(picture).toHaveAccessibleName('Rada Próbna, kadencja 2026-2027: 5 uchwał, 75% frekwencji, 4 h 12 min trwało najdłuższe posiedzenie, 2 posiedzenia');
    await expect(phone.getByRole('button', { name: 'Pobierz teczkę' })).toHaveCount(0);
    await phone.waitForTimeout(2000); // the numbers count up
    await phone.screenshot({ path: test.info().outputPath('01-telefon.png'), fullPage: true });
    for (const [format, name, size] of [['Post', 'post', [1080, 1350]], ['Relacja', 'relacja', [1080, 1920]]] as const) {
      await phone.getByRole('radio', { name: format }).click();
      const wait = phone.waitForEvent('download');
      await phone.getByRole('button', { name: 'Pobierz' }).click();
      const file = await wait;
      expect(file.suggestedFilename()).toBe(`kadencja-2026-2027-${name}.png`);
      const png = readFileSync(await file.path());
      expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual(size);
      await file.saveAs(test.info().outputPath(`02-${name}.png`));
    }
  });

  await test.step('Teczka ma wszystko, co powinna', async () => {
    await chair.goto(`/${SLUG}/summary`);
    const wait = chair.waitForEvent('download');
    await chair.getByRole('button', { name: 'Pobierz teczkę' }).click();
    const file = await wait;
    expect(file.suggestedFilename()).toBe('Teczka Rada Próbna 2026-2027.zip');
    await expect(chair.getByText('Gotowe:', { exact: false })).toBeVisible();
    await chair.screenshot({ path: test.info().outputPath('03-teczka.png'), fullPage: true });
    const zip = new PizZip(readFileSync(await file.path()));
    expect(Object.keys(zip.files).filter((f) => !zip.files[f].dir).sort()).toEqual([
      'Czytaj najpierw.txt', 'Głosowania.csv', 'Obecność.csv', 'Posiedzenia.csv', 'Protokoły/2026-10-14 Październikowe.html',
      ...[1, 2, 3, 4].map((n) => `Uchwały/Uchwała ${n}-2026-2027-RT.docx`), 'Uchwały/Uchwała 5-2026-2027-RT (projekt).docx', 'Uchwały.csv',
    ].sort());
    const text = (name: string) => zip.file(name)!.asUint8Array();
    const read = (name: string) => new TextDecoder().decode(text(name));
    expect(new PizZip(text('Uchwały/Uchwała 1-2026-2027-RT.docx')).file('word/document.xml')!.asText()).toContain('Zażółć gęślą jaźń.');
    expect(read('Protokoły/2026-10-14 Październikowe.html')).toContain('<li>Bartek &lt;Drugi&gt;</li>');
    const presence = read('Obecność.csv');
    expect(presence).toContain('Ala Pierwsza;obecny/a;obecny/a');
    expect(presence).toContain('Bartek Drugi;spóźniony/a;nieobecny/a');
    expect(presence).not.toContain('Na niby');
    expect(read('Czytaj najpierw.txt')).toContain('- 2026-11-18 Listopadowe');
  });

  expect(problems).toEqual([]);
});
