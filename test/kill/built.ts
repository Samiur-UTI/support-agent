/**
 * The kill test runs the compiled files in dist/, the same ones that go into the image.
 * TypeScript can't see them, so the types come from src/.
 */
const load = (file: string) => import(new URL(`../../dist/${file}`, import.meta.url).href);

export const { AppModule } = (await load('app.module.js')) as typeof import('../../src/app.module.js');
export const { loadConfig } = (await load('config.js')) as typeof import('../../src/config.js');
export const { Db } = (await load('db/db.js')) as typeof import('../../src/db/db.js');
export const { migrate } = (await load('db/migrate.js')) as typeof import('../../src/db/migrate.js');
export const { PaymentsClient } = (await load('payments/payments.client.js')) as typeof import('../../src/payments/payments.client.js');
export const { RefundWorker } = (await load('refunds/refund.worker.js')) as typeof import('../../src/refunds/refund.worker.js');
export const { DECIDER } = (await load('webhook/process.js')) as typeof import('../../src/webhook/process.js');
export const { MessagePickup } = (await load('webhook/pickup.js')) as typeof import('../../src/webhook/pickup.js');
