import { migrate } from './db/migrate.js';
import { importOrders } from './orders/import.js';
import { readAccounts, saveAccounts } from './staff/accounts.js';

const { OWNER_DATABASE_URL, DB_ROLE_SECRET } = process.env;
if (!OWNER_DATABASE_URL || !DB_ROLE_SECRET) throw new Error('Set OWNER_DATABASE_URL and DB_ROLE_SECRET');
const accounts = readAccounts(process.env.STAFF_ACCOUNTS); // first, so a mistake here stops the job before it changes anything
const applied = await migrate(OWNER_DATABASE_URL, DB_ROLE_SECRET);
console.log(applied.length ? `Applied ${applied.join(', ')}` : 'Nothing to apply');

// Counts only: the logs never hold an order or a phone number.
const { added, alreadyThere, totals } = await importOrders(OWNER_DATABASE_URL);
console.log(`Orders: ${added} added, ${alreadyThere} already there. File: ${totals.clean} clean, ${totals.fixed} fixed, ${totals.rejected} rejected, ${totals.undecided} undecided`);

if (accounts.length) {
  const saved = await saveAccounts(OWNER_DATABASE_URL, accounts);
  console.log(`Staff accounts: ${saved.added} added, ${saved.changed} with a new password, ${saved.same} unchanged`);
} else {
  console.log('STAFF_ACCOUNTS is not set, so no staff account was created or changed');
}
