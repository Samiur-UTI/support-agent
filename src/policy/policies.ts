import type { PoolClient } from 'pg';
import { type PolicyVersion, SILENT } from './settings.js';

/** The version in force at that moment, or null before the first one. Run it as the customer or as staff of the brand. */
export async function policyAt(tx: PoolClient, brand: string, at: Date): Promise<PolicyVersion | null> {
  const row = (await tx.query<PolicyVersion>(`
    select brand, version, starts_at, settings from policies
     where brand = $1 and starts_at <= $2 order by starts_at desc limit 1`, [brand, at])).rows[0];
  // A setting that is newer than this row counts as silent.
  return row ? { ...row, settings: { ...SILENT, ...row.settings } } : null;
}
