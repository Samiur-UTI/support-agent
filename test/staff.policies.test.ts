import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { Db } from '../src/db/db.js';
import { policyAt } from '../src/policy/policies.js';
import { SILENT } from '../src/policy/settings.js';
import { packNotice, unpackNotice } from '../src/staff/notices.js';
import type { Browser } from './support/browser.js';
import { testConfig } from './support/config.js';
import { type StaffSetup, staffSetup } from './support/staff.js';

const PAGE = '/staff/policies';
let s: StaffSetup;
let db: Db;
let nadia: Browser;
let tariq: Browser;
let bina: Browser;
beforeAll(async () => {
  s = await staffSetup();
  db = new Db(testConfig({}, (await s.owner.query('select current_database() as name')).rows[0].name));
});
afterAll(async () => { await db.onApplicationShutdown(); await s.close(); });
beforeEach(async () => {
  await s.reset();
  await s.owner.query(`insert into policies (brand, version, starts_at, created_by, settings) values
    ('aurora', 1, '2026-03-01 00:00+06', 'file', '{"return_days": 7, "refund_days": [5, 7], "damage_photo_required": true}'),
    ('aurora', 2, '2026-11-15 00:00+06', 'file', '{"return_days": 10, "return_days_sale": 3, "refund_days": [5, 7]}'),
    ('bytekart', 1, '2026-10-10 00:00+06', 'file', '{"cancel_until": "shipped"}')`);
  [nadia, tariq, bina] = await Promise.all([s.loggedIn('nadia'), s.loggedIn('tariq'), s.loggedIn('bina')]) as [Browser, Browser, Browser];
});

const rows = async (brand = 'aurora') => (await s.owner.query('select * from policies where brand = $1 order by version', [brand])).rows;
const audit = async () => (await s.owner.query('select * from audit order by id')).rows;
const notice = async (who: Browser) => /role="status">([^<]*)</.exec((await who.get(PAGE)).body)?.[1] ?? '';
/** Sends the form and returns the sentence that the person then sees. */
async function add(who: Browser, startsOn: string, changes: unknown, extra: Record<string, string> = {}): Promise<string> {
  const text = typeof changes === 'string' ? changes : JSON.stringify(changes);
  const res = await who.post(PAGE, { csrf: await who.csrf(), starts_on: startsOn, changes: text, ...extra });
  expect([res.status, res.headers.get('location')]).toEqual([303, PAGE]);
  return notice(who);
}

describe('adding a version', () => {
  test('carries the other settings forward, and says so in the audit', async () => {
    expect(await add(nadia, '2099-01-01', { return_days: 14 })).toMatch(/^Version 3 is saved and starts on 1 Jan 2099,? 00:00\.$/);
    expect(await notice(nadia)).toBe(''); // shown once
    expect((await rows())[2]).toMatchObject({
      version: 3, starts_at: new Date('2098-12-31T18:00:00Z'), created_by: 'nadia',
      settings: { ...SILENT, return_days: 14, return_days_sale: 3, refund_days: [5, 7] },
    });
    expect(await audit()).toMatchObject([{
      brand: 'aurora', phone: null, actor_type: 'staff', actor: 'nadia', action: 'policy_added', policy_version: 3,
      inputs: { starts_on: '2099-01-01', changes: { return_days: 14 } },
    }]);
  });

  test('null removes a rule', async () => {
    await add(nadia, '2099-01-01', { return_days_sale: null });
    expect((await rows())[2].settings).toEqual({ ...SILENT, return_days: 10, refund_days: [5, 7] });
  });

  test('a past start builds on the version of that day and names the later ones', async () => {
    const text = await add(nadia, '2026-05-01', { refund_days: [1, 2] });
    expect(text).toMatch(/Warning: later versions do not get this change: version 2 from 15 Nov 2026,? 00:00\./);
    expect(text).toContain('already answered keep the version they used');
    const [, two, three] = await rows();
    expect(three.settings).toEqual({ ...SILENT, return_days: 7, refund_days: [1, 2], damage_photo_required: true });
    expect(two.settings).toEqual({ return_days: 10, return_days_sale: 3, refund_days: [5, 7] });
  });

  test('before the first version, everything else is silent', async () => {
    expect(await add(nadia, '2025-01-01', { return_days: 5 })).toMatch(/version 1 from .*; version 2 from /);
    expect((await rows())[2].settings).toEqual({ ...SILENT, return_days: 5 });
  });

  test('the first version of a brand is number 1', async () => {
    await s.owner.query('truncate policies cascade');
    expect((await nadia.get(PAGE)).body).toContain('No version yet');
    await add(nadia, '2026-01-01', { return_days: 5 });
    expect(await rows()).toMatchObject([{ version: 1 }]);
  });

  test('starts exactly at midnight in Dhaka', async () => {
    await add(nadia, '2027-02-01', { return_days: 21 });
    const at = (time: string) => db.asStaff('aurora', (tx) => policyAt(tx, 'aurora', new Date(time)));
    expect(await at('2027-01-31T23:59:59.999+06:00')).toMatchObject({ version: 2, settings: { return_days: 10 } });
    expect(await at('2027-02-01T00:00:00+06:00')).toMatchObject({ version: 3, settings: { return_days: 21 } });
  });
});

describe('two versions at once', () => {
  test('the same start twice: a clear answer, and nothing is written', async () => {
    await add(nadia, '2099-01-01', { return_days: 14 });
    expect(await add(tariq, '2099-01-01', { return_days: 20 })).toBe('Nothing was saved. Version 3 already starts on that day. Choose another day.');
    expect(await rows()).toHaveLength(3);
    expect(await audit()).toHaveLength(1);
  });

  test('two adds at the same moment get two numbers', async () => {
    for (let round = 0; round < 5; round += 1) {
      const year = 2090 + round;
      await Promise.all([add(nadia, `${year}-01-01`, { return_days: 30 + round }), add(tariq, `${year}-06-01`, { damage_report_hours: 24 + round })]);
    }
    expect((await rows()).map((p) => p.version)).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
    expect(await audit()).toHaveLength(10);
  });

  test('the same start at the same moment: one is saved', async () => {
    const answers = await Promise.all([nadia, tariq].map((who) => add(who, '2099-01-01', { return_days: 14 })));
    expect(answers.filter((a) => a.includes('is saved'))).toHaveLength(1);
    expect(answers.filter((a) => a.includes('already starts on that day'))).toHaveLength(1);
    expect(await rows()).toHaveLength(3);
  });
});

test('wrong input writes nothing and says why', async () => {
  const good = '{"return_days": 14}';
  const cases: [string, string, string][] = [
    ['2099-01-01', '{return_days: 14}', 'not valid JSON'],
    ['2099-01-01', '', 'not valid JSON'],
    ['2099-01-01', '[]', 'Write one JSON object'],
    ['2099-01-01', '{}', 'Name at least one setting'],
    ['2099-01-01', '{"return_days": 14, "free_gift": true}', 'free_gift: there is no such setting'],
    ['2099-01-01', '{"__proto__": {"return_days": 1}}', '__proto__: there is no such setting'],
    ['2099-01-01', '{"return_days": "14"}', 'return_days: must be a whole number'],
    ['2099-01-01', `{"return_days": 14${' '.repeat(4_000)}}`, 'under 4000 characters'],
    ['2026-02-31', good, 'Choose a real date'],
    ['2026-13-01', good, 'Choose a real date'],
    ['01/02/2027', good, 'Choose a real date'],
    ['', good, 'Choose a real date'],
  ];
  for (const [startsOn, changes, why] of cases) {
    const text = await add(nadia, startsOn, changes);
    expect(text).toMatch(/^Nothing was saved\./);
    expect(text).toContain(why);
  }
  expect(await rows()).toHaveLength(2);
  expect(await audit()).toEqual([]);
});

test('line ends count once, as the browser counts them', async () => {
  const lines = '\r\n'.repeat(3_000);
  expect(await add(nadia, '2099-01-01', `{"return_days":${lines}14}`)).toContain('Version 3 is saved');
});

test('the brand and the name come from the session, and another brand sees nothing', async () => {
  await add(bina, '2099-01-01', { return_days: 99 }, { brand: 'aurora', username: 'nadia' });
  expect(await rows()).toHaveLength(2);
  expect((await rows('bytekart'))[1]).toMatchObject({ version: 2, created_by: 'bina', settings: { ...SILENT, cancel_until: 'shipped', return_days: 99 } });
  expect((await nadia.get(`${PAGE}?brand=bytekart`)).body).not.toContain('bina');
  const { body } = await bina.get(`${PAGE}?brand=aurora`);
  expect(body).not.toContain('15 Nov 2026');
  expect(body.match(/<article/g)).toHaveLength(2);
});

test('no login or no CSRF token: refused', async () => {
  const form = { starts_on: '2099-01-01', changes: '{"return_days": 14}' };
  for (const csrf of [{}, { csrf: 'wrong' }, { csrf: await tariq.csrf() }] as Record<string, string>[]) {
    expect((await nadia.post(PAGE, { ...form, ...csrf })).status).toBe(403);
  }
  expect((await nadia.post(PAGE, { ...form, csrf: await nadia.csrf() }, { origin: 'https://evil.example' })).status).toBe(403);
  nadia.cookies.clear();
  expect((await nadia.get(PAGE)).headers.get('location')).toBe('/staff/login');
  expect(await rows()).toHaveLength(2);
});

test('the page: newest start first, one version in force, silent settings named', async () => {
  await add(nadia, '2099-01-01', { return_days: 14 });
  await s.owner.query(`update policies set starts_at = now() - interval '1 minute' where version = 2`);
  const { body } = await nadia.get(PAGE);
  const cards = body.split('<article').slice(1);
  expect(cards.map((c) => /Version (\d+)/.exec(c)![1])).toEqual(['3', '2', '1']);
  expect(cards.map((c) => c.includes('In force now'))).toEqual([false, true, false]);
  expect(cards[0]).toContain('Added by nadia');
  expect(cards[1]).toContain('<dt>refund_days</dt><dd>[5,7]</dd>');
  expect(cards[1]).toContain('<dt>warranty</dt><dd>silent: a person decides</dd>'); // not in the stored row at all
  expect(body).toContain('<a href="/staff/policies">Policies</a>');
});

test('markup in the input is shown as text', async () => {
  const text = await add(nadia, '2099-01-01', { '<script>alert(1)</script>': 1 });
  expect(text).toContain('&lt;script&gt;alert(1)&lt;/script&gt;: there is no such setting');
  await s.owner.query(`update policies set created_by = '<script>x</script>', settings = '{"warranty": "<script>y</script>"}' where version = 2`);
  const { body } = await nadia.get(PAGE);
  expect(body).toContain('&lt;script&gt;x');
  expect(body).toContain('&lt;script&gt;y');
  expect(body).not.toContain('<script');
});

test('a long answer still fits in the cookie', async () => {
  const many = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`না${i}`, 1]));
  expect(await add(nadia, '2099-01-01', many)).toContain('And 195 more');
  const packed = packNotice({ good: true, text: 'না\u0001'.repeat(5_000) });
  expect(packed.length).toBeLessThanOrEqual(3_500);
  expect(unpackNotice(packed)).toMatchObject({ good: true, text: expect.stringMatching(/^না.*…$/s) });
});
