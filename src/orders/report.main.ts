import { writeFile } from 'node:fs/promises';
import { cleanOrders } from './clean.js';
import { readOrdersFile } from './file.js';
import { renderReport } from './report.js';

const { report } = cleanOrders(await readOrdersFile());
await writeFile(new URL('../../docs/orders-report.md', import.meta.url), renderReport(report));
console.log('Wrote docs/orders-report.md', report.totals);
