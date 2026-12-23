import { readdir, readFile } from 'node:fs/promises';
import { Client } from 'pg';
import { ROLES, rolePassword } from './roles.js';

const FOLDER = new URL('../../migrations/', import.meta.url);

export async function migrationNames(): Promise<string[]> {
  return (await readdir(FOLDER)).filter((f) => f.endsWith('.sql')).sort();
}

/** Runs as the table owner, in its own short job. The app itself never gets this connection. */
export async function migrate(ownerUrl: string, roleSecret: string): Promise<string[]> {
  const db = new Client({ connectionString: ownerUrl });
  await db.connect();
  const applied: string[] = [];
  try {
    await db.query('begin');
    await db.query('select pg_advisory_xact_lock(727274)'); // two jobs at once: the second waits, then finds nothing to do
    for (const role of ROLES) {
      const exists = (await db.query('select 1 from pg_roles where rolname = $1', [role])).rowCount;
      const verb = exists ? 'alter' : 'create';
      const { rows } = await db.query(
        `select format('${verb} role %I login nosuperuser nobypassrls nocreatedb nocreaterole noinherit password %L', $1::text, $2::text) as sql`,
        [role, rolePassword(roleSecret, role)],
      );
      await db.query(rows[0].sql);
    }
    await db.query('create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())');
    const done = new Set((await db.query('select name from schema_migrations')).rows.map((r) => r.name));
    for (const name of await migrationNames()) {
      if (done.has(name)) continue;
      await db.query(await readFile(new URL(name, FOLDER), 'utf8'));
      await db.query('insert into schema_migrations (name) values ($1)', [name]);
      applied.push(name);
    }
    await db.query('commit');
    return applied;
  } catch (e) {
    await db.query('rollback').catch(() => {});
    throw e;
  } finally {
    await db.end();
  }
}
