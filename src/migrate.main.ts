import { migrate } from './db/migrate.js';

const { OWNER_DATABASE_URL, DB_ROLE_SECRET } = process.env;
if (!OWNER_DATABASE_URL || !DB_ROLE_SECRET) throw new Error('Set OWNER_DATABASE_URL and DB_ROLE_SECRET');
const applied = await migrate(OWNER_DATABASE_URL, DB_ROLE_SECRET);
console.log(applied.length ? `Applied ${applied.join(', ')}` : 'Nothing to apply');
