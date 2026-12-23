import { randomBytes } from 'node:crypto';
import { Client } from 'pg';
import { migrate } from '../../src/db/migrate.js';
import { OWNER_URL, ROLE_SECRET, TEMPLATE, urlFor } from './config.js';

async function admin(sql: string): Promise<void> {
  const db = new Client({ connectionString: OWNER_URL });
  await db.connect();
  try { await db.query(sql); } finally { await db.end(); }
}

/** Runs once before all tests: migrates one database that every test file copies. */
export default async function setup(): Promise<void> {
  await admin(`drop database if exists ${TEMPLATE} with (force)`);
  await admin(`create database ${TEMPLATE}`);
  await migrate(urlFor(TEMPLATE), ROLE_SECRET);
}

/** A private copy, so test files can run at the same time. */
export async function freshDatabase(): Promise<{ name: string; owner: Client; drop: () => Promise<void> }> {
  const name = `support_agent_test_${randomBytes(6).toString('hex')}`;
  await admin(`create database ${name} template ${TEMPLATE}`);
  const owner = new Client({ connectionString: urlFor(name) });
  await owner.connect();
  return { name, owner, drop: async () => { await owner.end(); await admin(`drop database ${name} with (force)`); } };
}
