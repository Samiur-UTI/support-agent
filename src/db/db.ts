import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { Pool, type PoolClient } from 'pg';
import { CONFIG, type Config } from '../config.js';
import { migrationNames } from './migrate.js';
import { ROLES, type Role, rolePassword } from './roles.js';

const POOL_SIZE: Record<Role, number> = { app_customer: 10, app_staff: 4, app_worker: 4, app_pickup: 1, app_login: 2 };

type Work<T> = (tx: PoolClient) => Promise<T>;

/**
 * The only way to reach the database. Each method picks the role, so code can't forget to set the brand or phone.
 * Keep the work short: never wait for the model or the payment provider inside a transaction.
 */
@Injectable()
export class Db implements OnApplicationShutdown {
  private readonly pools: Record<Role, Pool>;

  constructor(@Inject(CONFIG) config: Config) {
    this.pools = Object.fromEntries(
      ROLES.map((role) => {
        const pool = new Pool({
          ...config.db,
          user: role,
          password: rolePassword(config.dbRoleSecret, role),
          max: POOL_SIZE[role],
          connectionTimeoutMillis: 5_000,
          statement_timeout: 10_000,
          idle_in_transaction_session_timeout: 15_000,
        });
        // A lost idle connection must not stop the app. The next query opens a new one.
        pool.on('error', (e) => console.error(`Idle ${role} connection lost: ${e.message}`));
        // The same for one in use: its query fails and the caller hears about it, but without a listener Node would stop the app.
        pool.on('connect', (c) => c.on('error', (e) => console.error(`Busy ${role} connection lost: ${e.message}`)));
        return [role, pool];
      }),
    ) as Record<Role, Pool>;
  }

  asCustomer<T>(brand: string, phone: string, work: Work<T>): Promise<T> {
    if (!brand || !phone) throw new Error('asCustomer needs a brand and a phone');
    return this.run('app_customer', { brand, phone }, work);
  }

  asStaff<T>(brand: string, work: Work<T>): Promise<T> {
    if (!brand) throw new Error('asStaff needs a brand');
    return this.run('app_staff', { brand, phone: '' }, work);
  }

  asWorker = <T>(work: Work<T>) => this.run('app_worker', null, work);
  asPickup = <T>(work: Work<T>) => this.run('app_pickup', null, work);
  asLogin = <T>(work: Work<T>) => this.run('app_login', null, work);

  private async run<T>(role: Role, who: { brand: string; phone: string } | null, work: Work<T>): Promise<T> {
    const tx = await this.pools[role].connect();
    let broken: Error | undefined;
    try {
      await tx.query('begin');
      // "true" = only for this transaction, so the next user of this connection starts with nothing.
      if (who) await tx.query(`select set_config('app.brand', $1, true), set_config('app.phone', $2, true)`, [who.brand, who.phone]);
      const result = await work(tx);
      await tx.query('commit');
      return result;
    } catch (e) {
      await tx.query('rollback').catch((r: Error) => { broken = r; });
      throw e;
    } finally {
      tx.release(broken); // a connection that could not roll back is thrown away
    }
  }

  /** Stops the start if any role could skip row-level security. */
  async assertSafeRoles(): Promise<void> {
    for (const role of ROLES) {
      const { rows } = await this.pools[role].query(`
        select current_user as name, r.rolsuper or r.rolbypassrls
               or exists (select 1 from pg_class where relowner = r.oid)
               or exists (select 1 from pg_auth_members where member = r.oid) as unsafe
          from pg_roles r where r.rolname = current_user`);
      if (rows[0]?.name !== role || rows[0].unsafe !== false) throw new Error(`Database role ${role} could skip row-level security`);
    }
  }

  /** The migration job and the app start together, so the app waits until its tables are there. */
  async waitForSchema(timeoutMs = 45_000, alsoNeeded: string[] = []): Promise<void> {
    const wanted = [...(await migrationNames()), ...alsoNeeded];
    const deadline = Date.now() + timeoutMs;
    for (let last = ''; ; ) {
      try {
        const { rows } = await this.pools.app_login.query('select name from schema_migrations');
        const have = new Set(rows.map((r) => r.name));
        const missing = wanted.filter((n) => !have.has(n));
        if (!missing.length) return;
        last = `missing ${missing.join(', ')}`;
      } catch (e) {
        last = (e as Error).message;
      }
      if (Date.now() > deadline) throw new Error(`Database is not ready: ${last}`);
      await new Promise((r) => setTimeout(r, 1_000));
    }
  }

  async onApplicationShutdown(): Promise<void> {
    await Promise.all(ROLES.map((r) => this.pools[r].end()));
  }
}
