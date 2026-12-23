import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AppModule } from '../../src/app.module.js';
import { hashPassword } from '../../src/staff/passwords.js';
import { StaffLogin } from '../../src/staff/login.js';
import { Browser } from './browser.js';
import { testConfig } from './config.js';
import { freshDatabase } from './database.js';
import { ScriptedProvider } from './provider.js';

export const PASSWORD = 'correct horse battery';

/** The whole app on a free port. The refund worker is not started, so a refund stays where the test puts it. */
export async function staffSetup() {
  const { name, owner, drop } = await freshDatabase();
  const provider = new ScriptedProvider();
  const config = testConfig({ paymentsUrl: await provider.start() }, name);
  const module = await Test.createTestingModule({ imports: [AppModule.with(config)] }).compile();
  const app: INestApplication = module.createNestApplication();
  await app.listen(0, '127.0.0.1');
  const url = await app.getUrl();
  const login = app.get(StaffLogin);
  login.failureTakesMs = 0;
  const hash = await hashPassword(PASSWORD);

  return {
    owner, provider, url, login,
    /** Empty tables and three people: two of Aurora, one of ByteKart. */
    reset: async () => {
      provider.reset();
      await owner.query('truncate orders, messages, refunds, tasks, audit, outbox, markers, staff_sessions, staff_accounts, policies cascade');
      await owner.query(`insert into staff_accounts (username, brand, password_hash)
                         values ('nadia', 'aurora', $1), ('tariq', 'aurora', $1), ('bina', 'bytekart', $1)`, [hash]);
    },
    loggedIn: async (username: string) => {
      const browser = new Browser(url);
      const res = await browser.logIn(username, PASSWORD);
      if (res.status !== 303) throw new Error(`Login failed: ${res.status}`);
      return browser;
    },
    close: async () => { await app.close(); await provider.close(); await drop(); },
  };
}
export type StaffSetup = Awaited<ReturnType<typeof staffSetup>>;
