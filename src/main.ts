import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { loadConfig } from './config.js';
import { Db } from './db/db.js';
import { importName, readOrdersFile } from './orders/file.js';
import { DailyReport } from './refunds/daily.report.js';
import { RefundWorker } from './refunds/refund.worker.js';
import { MessagePickup } from './webhook/pickup.js';

const config = loadConfig();
const app = await NestFactory.create(AppModule.with(config));
app.getHttpAdapter().getInstance().disable('x-powered-by'); // nobody needs to know which framework this is
app.enableShutdownHooks();
await app.get(Db).waitForSchema(45_000, [importName(await readOrdersFile())]);
await app.get(Db).assertSafeRoles();
await app.listen(config.port, '0.0.0.0');
app.get(RefundWorker).start();
app.get(MessagePickup).start();
app.get(DailyReport).start();
if (!config.cloudflare) console.warn('No key for the AI model: every message is read in rules mode');
