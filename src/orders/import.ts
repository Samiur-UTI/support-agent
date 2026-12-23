import { Client } from 'pg';
import { cleanOrders, type Group } from './clean.js';
import { importName, readOrdersFile } from './file.js';

export interface ImportResult { added: number; alreadyThere: number; totals: Record<Group, number> }

/** Runs as the table owner, after the migrations. An order that is already stored is never touched. */
export async function importOrders(ownerUrl: string, file?: URL): Promise<ImportResult> {
  const text = await readOrdersFile(file);
  const { rows, report } = cleanOrders(text);
  const db = new Client({ connectionString: ownerUrl, connectionTimeoutMillis: 5_000 });
  try {
    await db.connect();
    await db.query('begin');
    await db.query('select pg_advisory_xact_lock(727275)'); // two jobs at once: the second waits, then adds nothing
    const saved = await db.query(
      `insert into orders (brand, order_id, phone, item, qty, total_bdt, order_date, status, payment, problems, raw)
       select brand, order_id, phone, item, qty, total_bdt, order_date, status, payment, problems, raw
         from jsonb_populate_recordset(null::orders, $1)
       on conflict (brand, order_id) do nothing`, // a live cancel or address change must survive the next release
      [JSON.stringify(rows)],
    );
    // Railway shows this job as a success even when it crashed. This row is how the app knows that the orders are really there.
    await db.query('insert into schema_migrations (name) values ($1) on conflict do nothing', [importName(text)]);
    await db.query('commit');
    const added = saved.rowCount ?? 0;
    return { added, alreadyThere: rows.length - added, totals: report.totals };
  } catch (e) {
    await db.query('rollback').catch(() => {});
    // Only the message: PostgreSQL's details can hold a whole row, phone included.
    throw new Error(`Order import failed: ${(e as Error).message}`);
  } finally {
    await db.end().catch(() => {});
  }
}
