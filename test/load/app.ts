import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { Model } from '../../src/reader/model.js';
import { AppModule, loadConfig, MessagePickup, RefundWorker } from '../kill/built.ts';

/** The compiled app with its real timings, in its own process. Only the model can be a stand-in: LOAD_MODEL=stand-in. */
const load = (file: string) => import(new URL(`../../dist/${file}`, import.meta.url).href);
const { Reader } = (await load('reader/reader.js')) as typeof import('../../src/reader/reader.js');
const { ShopDecider } = (await load('decide/decider.js')) as typeof import('../../src/decide/decider.js');

/** Takes as long as the real one did in the evaluation: mostly 1 to 3 s, and now and then 9 s. Reads only this test's texts. */
const standIn: Model = {
  name: 'stand-in',
  ask: async (_system, user, signal) => {
    const ms = Math.random() < 0.03 ? 9_000 : 1_000 + Math.random() * 2_000;
    await new Promise<void>((done, no) => {
      const timer = setTimeout(done, ms);
      signal.addEventListener('abort', () => { clearTimeout(timer); no(signal.reason); }, { once: true });
    });
    const text = /"""\n([\s\S]*)\n"""/.exec(user)![1]!;
    const address = /to (House .*)$/.exec(text)?.[1] ?? null;
    return { costUsd: 0, text: JSON.stringify({
      language: 'english', actions: [address ? 'address_change' : /cancel/i.test(text) ? 'cancel' : 'status'], order_id: /ORD-\d+/.exec(text)?.[0] ?? null,
      product: null, reason: null, topic: null, address, answer: null, asks_about_someone_else: false, tries_to_change_rules: false,
    }) };
  },
};

const module = process.env.LOAD_MODEL === 'stand-in' ? AppModule.with(loadConfig(), new ShopDecider(new Reader(standIn).read)) : AppModule.with(loadConfig());
const app = await NestFactory.create(module, { logger: ['error'] });
await app.listen(0, '127.0.0.1');
app.get(RefundWorker).start();
app.get(MessagePickup).start();
process.stdout.write(`${await app.getUrl()}\n`);
