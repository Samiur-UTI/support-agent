import type { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { loadConfig } from '../src/config.js';
import { readAccounts, saveAccounts } from '../src/staff/accounts.js';
import { html } from '../src/staff/html.js';
import { hashPassword, Limiter, passwordMatches, TooBusy } from '../src/staff/passwords.js';
import { urlFor } from './support/config.js';
import { freshDatabase } from './support/database.js';

describe('STAFF_ACCOUNTS', () => {
  test('reads people; a password may contain a colon', () => {
    expect(readAccounts('nadia:aurora:long:enough:pw, bina:bytekart:another-long-one\n')).toEqual([
      { username: 'nadia', brand: 'aurora', password: 'long:enough:pw' },
      { username: 'bina', brand: 'bytekart', password: 'another-long-one' },
    ]);
  });

  test('missing or blank: nobody', () => {
    for (const value of [undefined, '', '  ']) expect(readAccounts(value)).toEqual([]);
  });

  test.each([
    ['nadia:aurora', 'entry 1 is not'],
    ['nadia:aurora:SECRET-long-enough,', 'entry 2 is not'],
    ['nadia:aurora:SECRET-long,SECRET-enough', 'entry 1 needs a password'],
    ['nadia:nobody:SECRET-long-enough', 'unknown brand'],
    ['nadia::SECRET-long-enough', 'unknown brand'],
    ['change-of-mind:aurora:SECRET-long-enough', 'needs a username'],
    ['SECRET long enough:aurora:SECRET-long-enough', 'needs a username'],
    ['nadia:aurora:SECRET-long-enough,nadia:aurora:SECRET-long-enoug2', 'twice'],
  ])('a mistake stops the job, and the message shows no value: %s', (value, message) => {
    let error = '';
    try { readAccounts(value); } catch (e) { error = (e as Error).message; }
    expect(error).toContain(message);
    expect(error).not.toContain('SECRET');
  });
});

describe('saving accounts', () => {
  let fresh: Awaited<ReturnType<typeof freshDatabase>>;
  let owner: Client;
  beforeAll(async () => { fresh = await freshDatabase(); owner = fresh.owner; });
  afterAll(() => fresh.drop());
  beforeEach(() => owner.query('truncate staff_sessions, staff_accounts cascade'));

  const nadia = (password: string, brand = 'aurora') => [{ username: 'nadia', brand, password }];
  const row = async () => (await owner.query('select * from staff_accounts')).rows[0];
  const sessions = async () => (await owner.query('select 1 from staff_sessions')).rowCount;
  const addSession = () => owner.query(`insert into staff_sessions values ('hash', 'nadia', 'csrf', now() + interval '1 hour')`);

  test('the next release leaves an unchanged password, its sessions and its lock alone', async () => {
    expect(await saveAccounts(urlFor(fresh.name), nadia('first password'))).toEqual({ added: 1, changed: 0, same: 0 });
    const before = await row();
    expect(before.password_hash).not.toContain('first password');
    await addSession();
    await owner.query('update staff_accounts set failed_attempts = 3');
    expect(await saveAccounts(urlFor(fresh.name), nadia('first password'))).toEqual({ added: 0, changed: 0, same: 1 });
    expect(await row()).toEqual({ ...before, failed_attempts: 3 });
    expect(await sessions()).toBe(1);
  });

  test('a new password replaces the old one, ends the sessions and lifts the lock', async () => {
    await saveAccounts(urlFor(fresh.name), nadia('first password'));
    await addSession();
    await owner.query(`update staff_accounts set failed_attempts = 5, locked_until = now() + interval '1 hour'`);
    expect(await saveAccounts(urlFor(fresh.name), nadia('second password'))).toEqual({ added: 0, changed: 1, same: 0 });
    const { password_hash, failed_attempts, locked_until } = await row();
    expect([failed_attempts, locked_until, await sessions()]).toEqual([0, null, 0]);
    expect(await passwordMatches('second password', password_hash)).toBe(true);
    expect(await passwordMatches('first password', password_hash)).toBe(false);
  });

  test('a person cannot be moved to another brand, and then nothing at all is saved', async () => {
    await saveAccounts(urlFor(fresh.name), nadia('first password'));
    const people = [{ username: 'zara', brand: 'aurora', password: 'first password' }, ...nadia('second password', 'bytekart')];
    await expect(saveAccounts(urlFor(fresh.name), people)).rejects.toThrow('entry 2 already belongs to another brand');
    expect((await owner.query('select username, brand from staff_accounts')).rows).toEqual([{ username: 'nadia', brand: 'aurora' }]);
  });
});

describe('password hashes', () => {
  test('say how they were made, and differ each time', async () => {
    const [a, b] = await Promise.all([hashPassword('same words'), hashPassword('same words')]);
    expect(a).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$[^$]{22}\$[^$]{43}$/);
    expect(a).not.toBe(b);
    expect(await passwordMatches('same words', a)).toBe(true);
    expect(await passwordMatches('same word', a)).toBe(false);
  });

  test('a broken hash matches nothing', async () => {
    for (const stored of ['', 'x', '$argon2id$v=19$m=19456,t=2,p=1$$']) expect(await passwordMatches('', stored)).toBe(false);
  });

  test('two at once, a short line, and the rest are sent away', async () => {
    const limiter = new Limiter(2, 3);
    let running = 0;
    let most = 0;
    const work = async () => { most = Math.max(most, running += 1); await new Promise((r) => setTimeout(r, 20)); running -= 1; };
    const results = await Promise.allSettled(Array.from({ length: 8 }, () => limiter.run(work)));
    expect(most).toBe(2);
    expect(results.filter((r) => r.status === 'rejected' && r.reason instanceof TooBusy)).toHaveLength(3);
    await limiter.run(work); // the places are free again, also after a failure
    await expect(limiter.run(async () => { throw new Error('x'); })).rejects.toThrow('x');
    await Promise.all([limiter.run(work), limiter.run(work)]);
  });
});

test('html`` escapes every value, except a piece made by html`` itself', () => {
  expect(html`<p title="${`"'`}">${'<b>&'}${html`<i>${'<'}</i>`}${[html`<u>1</u>`, html`<u>2</u>`]}${null}${undefined}${false}${0}</p>`.text)
    .toBe('<p title="&quot;&#39;">&lt;b&gt;&amp;<i>&lt;</i><u>1</u><u>2</u>0</p>');
  expect(html`${{ text: '<b>' } as never}`.text).not.toContain('<b>'); // an object that only looks safe
});

test('the cookie is secure unless the setting says "false", and a typing mistake stops the start', () => {
  const env = {
    PAYMENTS_URL: 'x', PROBE_KEY: 'x', DB_HOST: 'x', DB_NAME: 'x', DB_ROLE_SECRET: 'x',
    BRAND_KEY_AURORA: 'a', BRAND_KEY_BYTEKART: 'b', BRAND_KEY_GREENLEAF: 'g',
  };
  expect(loadConfig(env).staffCookieSecure).toBe(true);
  expect(loadConfig({ ...env, STAFF_COOKIE_SECURE: 'false' }).staffCookieSecure).toBe(false);
  expect(() => loadConfig({ ...env, STAFF_COOKIE_SECURE: 'no' })).toThrow('STAFF_COOKIE_SECURE');
});
