import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { Browser } from './support/browser.js';
import { PASSWORD, type StaffSetup, staffSetup } from './support/staff.js';

let s: StaffSetup;
let visitor: Browser;
beforeAll(async () => { s = await staffSetup(); });
afterAll(() => s.close());
beforeEach(async () => { await s.reset(); visitor = new Browser(s.url); });

const account = async (username = 'nadia') => (await s.owner.query('select * from staff_accounts where username = $1', [username])).rows[0];
const sessions = async () => (await s.owner.query('select * from staff_sessions')).rows;

const PAGES = ['/staff', '/staff/outbox', '/staff/policies', '/staff/test-customers'];
const CHANGES = [
  '/staff/refunds/ORD-1/approve', '/staff/refunds/ORD-1/reject', '/staff/refunds/ORD-1/try-again', '/staff/refunds/ORD-1/settle', '/staff/tasks/7b0f3a52-0000-4000-8000-000000000000/received', '/staff/tasks/7b0f3a52-0000-4000-8000-000000000000/refuse',
  '/staff/tasks/7b0f3a52-0000-4000-8000-000000000000/done', '/staff/policies', '/staff/test-customers', '/staff/logout',
];

describe('logging in', () => {
  test('gives a session cookie that scripts and other sites cannot use, and stores only its hash', async () => {
    const res = await visitor.logIn(' Nadia ', PASSWORD);
    expect([res.status, res.headers.get('location')]).toEqual([303, '/staff']);
    const cookie = visitor.setCookies.find((c) => c.startsWith('staff_session='))!;
    for (const flag of ['HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/staff', 'Max-Age=28800']) expect(cookie).toContain(flag);
    const token = visitor.cookies.get('staff_session')!;
    expect(Buffer.from(token, 'base64url')).toHaveLength(32);
    const [row] = await sessions();
    expect(JSON.stringify(row)).not.toContain(token);
    expect(row.token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(row.expires_at.getTime() - Date.now()).toBeGreaterThan(7.9 * 3_600_000);
    expect(row.expires_at.getTime() - Date.now()).toBeLessThan(8.1 * 3_600_000);
    const list = await visitor.get('/staff');
    expect([list.status, list.body.includes('nadia'), list.body.includes('Aurora')]).toEqual([200, true, true]);
  });

  test('a wrong password, an unknown username and a locked account get exactly the same answer', async () => {
    const wrong = await visitor.logIn('nadia', 'nope');
    const unknown = await visitor.logIn('nobody', PASSWORD);
    const strange = await visitor.logIn("' or 1=1 --\0", PASSWORD);
    await s.owner.query(`update staff_accounts set locked_until = now() + interval '1 minute' where username = 'tariq'`);
    const locked = await visitor.logIn('tariq', PASSWORD);
    expect(wrong.status).toBe(401);
    expect(wrong.body).toContain('Wrong username or password');
    for (const other of [unknown, strange, locked]) expect([other.status, other.body]).toEqual([401, wrong.body]);
    expect(visitor.cookies.size).toBe(0);
    expect(await sessions()).toEqual([]);
  });

  test('a failure takes a fixed time at least, for known and unknown usernames', async () => {
    s.login.failureTakesMs = 400;
    try {
      for (const name of ['nadia', 'nobody']) {
        const start = Date.now();
        await visitor.logIn(name, 'nope');
        expect(Date.now() - start).toBeGreaterThanOrEqual(395);
      }
    } finally { s.login.failureTakesMs = 0; }
  });

  test('form fields that are lists or missing are just wrong', async () => {
    for (const form of [{}, { 'username[]': 'nadia', 'password[a]': PASSWORD }]) {
      expect((await visitor.post('/staff/login', form as Record<string, string>)).status).toBe(401);
    }
  });

  test('every login starts a new session, ends the old one of this browser and clears expired ones', async () => {
    await s.owner.query(`insert into staff_sessions values ('old', 'tariq', 'c', now() - interval '1 second')`);
    await visitor.logIn('nadia', PASSWORD);
    const first = visitor.cookies.get('staff_session');
    await visitor.logIn('nadia', PASSWORD);
    expect(visitor.cookies.get('staff_session')).not.toBe(first);
    expect(await sessions()).toHaveLength(1);
    const thief = new Browser(s.url);
    thief.cookies.set('staff_session', first!);
    expect((await thief.get('/staff')).status).toBe(303);
  });

  test('from another site: refused, even with the right password', async () => {
    for (const origin of ['https://evil.example', 'null', `${s.url}.evil.example`]) {
      const res = await visitor.post('/staff/login', { username: 'nadia', password: PASSWORD }, { origin });
      expect(res.status).toBe(403);
    }
    expect(await sessions()).toEqual([]);
  });
});

describe('the lock', () => {
  test('after five failures the right password does not work, and after 15 minutes it does', async () => {
    for (let i = 0; i < 4; i += 1) await visitor.logIn('nadia', 'nope');
    expect((await account()).locked_until).toBeNull();
    await visitor.logIn('nadia', 'nope');
    const minutes = ((await account()).locked_until.getTime() - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(14.8);
    expect(minutes).toBeLessThan(15.2);
    expect((await visitor.logIn('nadia', PASSWORD)).status).toBe(401);
    expect((await visitor.logIn('tariq', PASSWORD)).status).toBe(303); // nobody else is locked

    await s.owner.query(`update staff_accounts set locked_until = now() - interval '1 second' where username = 'nadia'`);
    expect((await visitor.logIn('nadia', 'nope')).status).toBe(401);
    expect(await account()).toMatchObject({ failed_attempts: 1, locked_until: null }); // a fresh count, not one more strike
    expect((await visitor.logIn('nadia', PASSWORD)).status).toBe(303);
    expect(await account()).toMatchObject({ failed_attempts: 0, locked_until: null });
  });

  test('twelve guesses at once: only five are checked', async () => {
    const guesses = Array.from({ length: 12 }, (_, i) => new Browser(s.url).logIn('nadia', `guess ${i}`));
    expect((await Promise.all(guesses)).every((r) => r.status === 401)).toBe(true);
    expect((await account()).failed_attempts).toBe(5); // a guess that finds the lock is not counted, because it is not checked
    expect((await visitor.logIn('nadia', PASSWORD)).status).toBe(401);
  });
});

describe('the session', () => {
  test('without one, every page and every change leads to the login and shows nothing', async () => {
    const strangers = [new Browser(s.url), new Browser(s.url)];
    strangers[1]!.cookies.set('staff_session', 'made-up');
    for (const stranger of strangers) {
      for (const path of PAGES) expect(await stranger.get(path)).toMatchObject({ status: 303, body: expect.not.stringContaining('ORD-') });
      for (const path of CHANGES) {
        const res = await stranger.post(path, { csrf: 'x', text: 'x' });
        expect([path, res.status, res.headers.get('location')]).toEqual([path, 303, '/staff/login']);
      }
    }
    expect((await s.owner.query('select 1 from orders')).rowCount).toBe(0);
  });

  test('ends after its time', async () => {
    const nadia = await s.loggedIn('nadia');
    expect((await nadia.get('/staff')).status).toBe(200);
    await s.owner.query(`update staff_sessions set expires_at = now() - interval '1 second'`);
    expect((await nadia.get('/staff')).headers.get('location')).toBe('/staff/login');
  });

  test('ends at logout, also for a copied cookie', async () => {
    const nadia = await s.loggedIn('nadia');
    const copy = new Browser(s.url);
    copy.cookies.set('staff_session', nadia.cookies.get('staff_session')!);
    const res = await nadia.post('/staff/logout', { csrf: await nadia.csrf() });
    expect(res.headers.get('location')).toBe('/staff/login');
    expect(nadia.cookies.has('staff_session')).toBe(false);
    expect(await sessions()).toEqual([]);
    expect((await copy.get('/staff')).status).toBe(303);
  });
});

describe('every change', () => {
  test('needs the CSRF token of this very session', async () => {
    const nadia = await s.loggedIn('nadia');
    const tariq = await s.loggedIn('tariq');
    for (const form of [{}, { csrf: '' }, { csrf: 'wrong' }, { csrf: await tariq.csrf() }] as Record<string, string>[]) {
      for (const path of CHANGES) expect([path, (await nadia.post(path, form)).status]).toEqual([path, 403]);
    }
    expect(await sessions()).toHaveLength(2); // the logout did not work either
  });

  test('is refused from another site, even with the right token', async () => {
    const nadia = await s.loggedIn('nadia');
    const csrf = await nadia.csrf();
    for (const path of CHANGES) expect((await nadia.post(path, { csrf, text: 'x' }, { origin: 'https://evil.example' })).status).toBe(403);
    expect((await s.owner.query('select 1 from audit')).rowCount).toBe(0);
  });
});

test('every answer under /staff carries the protective headers, and no page has a script or an inline style', async () => {
  const nadia = await s.loggedIn('nadia');
  const answers = [
    await visitor.get('/staff/login'), await visitor.get('/staff'), await visitor.get('/staff/nothing/here'), await visitor.logIn('a', 'b'),
    await nadia.post('/staff/logout'), ...(await Promise.all([...PAGES, '/staff/style.css'].map((p) => nadia.get(p)))),
  ];
  for (const { headers, body } of answers) {
    expect(headers.get('content-security-policy'))
      .toBe("default-src 'none'; style-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
    expect(headers.get('cache-control')).toBe('no-store');
    expect(headers.get('x-content-type-options')).toBe('nosniff');
    expect(headers.get('referrer-policy')).toBe('same-origin');
    expect(body).not.toMatch(/<script|style=|\son\w+=/i);
  }
  expect((await visitor.get('/staff/style.css')).headers.get('content-type')).toContain('text/css');
});
