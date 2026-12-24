import { test, expect, type Page } from '@playwright/test';
import { electionNote, electionOutcome } from '../src/lib/election';
import { DESKTOP, assertLocalApp, createCouncil, database, openDevice, signIn } from './setup';

const SLUG = 'wybory';
const rows = (votes: Record<string, number>) => Object.entries(votes).map(([name, n]) => ({ id: name, name, votes: n }));
const names = (list: { name: string }[]) => list.map((r) => r.name).join('');

test('kto został wybrany: remisy i próg', () => {
  const check = (votes: Record<string, number>, seats: number, cast: number, rule: 'plurality' | 'absolute') => {
    const o = electionOutcome(rows(votes), seats, cast, rule);
    return { elected: [...o.electedIds].join(''), left: o.left, next: names(o.next) };
  };
  expect(check({ A: 1, B: 3 }, 1, 4, 'plurality')).toEqual({ elected: 'B', left: 0, next: '' });
  expect(check({ A: 2, B: 2 }, 1, 4, 'plurality')).toEqual({ elected: '', left: 1, next: 'AB' });
  expect(check({ A: 5, B: 3, C: 3, D: 1 }, 2, 6, 'plurality')).toEqual({ elected: 'A', left: 1, next: 'BC' });
  expect(check({ A: 3, B: 3 }, 2, 3, 'plurality')).toEqual({ elected: 'AB', left: 0, next: '' });
  expect(check({ A: 2, B: 0 }, 2, 2, 'plurality')).toEqual({ elected: 'A', left: 1, next: 'B' });
  expect(check({ A: 3, B: 2, C: 1 }, 1, 6, 'absolute')).toEqual({ elected: '', left: 1, next: 'AB' }); // half is not more than half
  expect(check({ A: 4, B: 2, C: 1 }, 1, 7, 'absolute')).toEqual({ elected: 'A', left: 0, next: '' });
  expect(check({ A: 4, B: 3, C: 2, D: 2, E: 1 }, 2, 7, 'absolute')).toEqual({ elected: 'A', left: 1, next: 'BCD' });
  expect(electionNote(electionOutcome(rows({ A: 2, B: 2 }), 1, 4), 'plurality')).toBe('Remis o ostatnie miejsce: A, B.');
  const invalid = electionOutcome(rows({ A: 1, B: 0 }), 1, 1, 'plurality', false);
  expect([invalid.electedIds.size, invalid.left, names(invalid.next)]).toEqual([0, 1, 'AB']);
});

test('wybory z drugą turą, oglądane na transmisji', async ({ browser, baseURL }) => {
  await assertLocalApp(baseURL!);
  const problems: string[] = [];
  const council = await createCouncil({ slug: SLUG, short: 'RB', names: ['Ala Pierwsza', 'Bartek Drugi', 'Celina Trzecia', 'Darek Czwarty'], kr: false });
  const db = database();
  const { data: s, error } = await db.from('sessions').insert({
    organ_id: council.organId, term_id: council.termId, title: 'Wyborcze', status: 'in_progress', attendance_mode: 'chair',
    scheduled_at: new Date().toISOString(), opened_at: new Date().toISOString(), chaired_by: council.chair.id,
    stream_url: 'https://www.youtube.com/watch?v=aaaaaaaaaaa',
  }).select('id').single();
  if (error) throw error;
  const id = s.id as string;
  await db.from('agenda_items').insert({ session_id: id, position: 1, title: 'Delegat do Senatu', item_type: 'election' });
  await db.from('attendance').insert(council.councillors.map((c) => ({ session_id: id, mandate_id: c.mandateId, status: 'present' })));

  const chair = await openDevice(browser, 'przewodnicząca', problems, DESKTOP);
  const viewer = await openDevice(browser, 'widz', problems, DESKTOP); // never signs in
  const phones = await Promise.all(council.councillors.map((c) => openDevice(browser, c.name, problems)));
  await Promise.all([viewer.goto(`/${SLUG}/transmisja/${id}`), ...[chair, ...phones].map(async (page, i) => {
    await signIn(page, i ? council.councillors[i - 1] : council.chair);
    await page.waitForURL(`**/${SLUG}/sessions`);
    await page.goto(`/${SLUG}/sessions/${id}/live`);
  })]);

  const vote = async (choices: string[]) => {
    await Promise.all(phones.map(async (p: Page, i) => {
      await p.getByRole('button', { name: choices[i], exact: true }).click();
      await p.getByRole('button', { name: 'Oddaj głos' }).click();
      await expect(p.getByText('Głos oddany (tajnie)')).toBeVisible();
    }));
    await chair.getByRole('button', { name: 'Zakończ wybory' }).click();
    await expect(chair.getByRole('button', { name: 'Zakończ wybory' })).toBeHidden();
  };

  await test.step('Pierwsza tura: nikt nie ma ponad połowy', async () => {
    await expect(viewer.getByText('Obecni: 4 z 4, jest kworum')).toBeVisible();
    await chair.getByRole('button', { name: 'Otwórz wybory' }).click();
    await chair.getByLabel('Kandydaci').fill('Jan\nAnna\nPiotr');
    await chair.getByRole('radio', { name: 'Ponad połowa głosów' }).click();
    await chair.getByRole('button', { name: 'Otwórz głosowanie' }).click();
    await expect(phones[0].getByText('Zasada: wymagana ponad połowa oddanych głosów.')).toBeVisible();
    await expect(phones[0].getByRole('button', { name: 'Piotr', exact: true })).toBeVisible();
    await phones[0].screenshot({ path: test.info().outputPath('01-telefon.png') });
    await expect(viewer.getByText('Trwa głosowanie w wyborach')).toBeVisible();
    await vote(['Jan', 'Jan', 'Anna', 'Anna']);
    await expect(chair.getByText('Nikt nie został wybrany.', { exact: false }).first()).toBeVisible();
    await expect(viewer.getByText('Nikt nie został wybrany.', { exact: false })).toBeVisible();
  });

  await test.step('Druga tura ma już wpisanych kandydatów i wyłania zwycięzcę', async () => {
    await chair.getByRole('button', { name: '2. tura', exact: true }).click();
    await expect(chair.getByLabel('Kandydaci')).toHaveValue('Jan\nAnna');
    await expect(chair.getByRole('radio', { name: 'Ponad połowa głosów' })).toBeChecked();
    await chair.screenshot({ path: test.info().outputPath('02-druga-tura.png'), fullPage: true });
    await chair.getByRole('button', { name: 'Otwórz głosowanie' }).click();
    await vote(['Jan', 'Anna', 'Anna', 'Anna']);
    await expect(chair.getByText('Anna · wybrany/a').first()).toBeVisible();
    await expect(chair.getByRole('button', { name: /\d\. tura/ })).toHaveCount(0);
    await expect(viewer.getByText('Delegat do Senatu (2. tura)')).toBeVisible();
    await expect(viewer.getByLabel('wybrany/a')).toBeVisible();
    for (const c of council.councillors) await expect(viewer.getByText(c.name)).toHaveCount(0);
    await viewer.screenshot({ path: test.info().outputPath('03-transmisja.png'), fullPage: true });
  });

  await test.step('Bez kworum wybory są nieważne i można je powtórzyć', async () => {
    await db.from('agenda_items').insert({ session_id: id, position: 2, title: 'Delegat do Komisji', item_type: 'election' });
    const gone = council.councillors.slice(1).map((c) => c.mandateId);
    await db.from('attendance').update({ status: 'left_early' }).eq('session_id', id).in('mandate_id', gone);
    await chair.reload();
    await chair.getByRole('button', { name: 'Otwórz wybory' }).last().click();
    await chair.getByLabel('Kandydaci').fill('Ewa\nOla');
    await chair.getByRole('button', { name: 'Otwórz głosowanie' }).click();
    await phones[0].getByRole('button', { name: 'Ewa', exact: true }).click();
    await phones[0].getByRole('button', { name: 'Oddaj głos' }).click();
    await expect(phones[0].getByText('Głos oddany (tajnie)')).toBeVisible();
    await chair.getByRole('button', { name: 'Zakończ wybory' }).click();
    const note = 'Brak kworum: wybory są nieważne, nikt nie został wybrany.';
    await expect(chair.getByText(note).first()).toBeVisible();
    await expect(viewer.getByText(note)).toBeVisible();
    await expect(chair.getByText('Ewa · wybrany/a')).toHaveCount(0);
    await chair.getByRole('button', { name: 'Powtórz wybory' }).click();
    await expect(chair.getByLabel('Kandydaci')).toHaveValue('Ewa\nOla');
    await chair.screenshot({ path: test.info().outputPath('04-bez-kworum.png'), fullPage: true });
    await db.from('attendance').update({ status: 'present' }).eq('session_id', id).in('mandate_id', gone);
    await chair.reload();
    await phones[1].reload();
  });

  await test.step('Mówca i koniec posiedzenia na transmisji', async () => {
    await phones[1].getByRole('button', { name: 'Zabierz głos' }).click();
    await chair.getByRole('button', { name: 'Udziel głosu' }).click();
    await expect(viewer.getByText('Głos ma Bartek Drugi')).toBeVisible();
    await chair.getByRole('button', { name: 'Zamknij posiedzenie' }).click();
    await expect(viewer.getByText('Posiedzenie zakończone')).toBeVisible();
    await db.from('sessions').update({ stream_url: null }).eq('id', id);
    expect((await viewer.request.get(`/${SLUG}/transmisja/${id}/stan`)).status()).toBe(404);
  });

  expect(problems).toEqual([]);
});
