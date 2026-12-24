import type { PoolClient } from 'pg';

/**
 * One customer at a time, until the transaction ends. Without it, two messages could both see "nothing refunded today".
 * Always the first statement: every later one then sees what the previous holder saved.
 * The order is always customer first, message row second. Any other order could make two transactions wait for each other.
 */
export async function lockCustomer(tx: PoolClient, brand: string, phone: string): Promise<void> {
  // Two customers with the same number would only wait for each other for a moment.
  await tx.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [`${brand} ${phone}`]);
}
