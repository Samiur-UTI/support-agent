import 'reflect-metadata';
import { writeSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { NestFactory } from '@nestjs/core';
import type { PoolClient } from 'pg';
import type { ClaimedRefund } from '../../src/refunds/refund.worker.js';
import type { Decider } from '../../src/webhook/process.js';
import { AppModule, Db, DECIDER, loadConfig, MessagePickup, PaymentsClient, RefundWorker } from './built.ts';
import type { AppLine, Point } from './points.ts';

/**
 * The real app with the real timings, plus two things that only this test has:
 * a simple decider, and one place where the app stops and waits to be killed.
 */
const point = process.env.KILL_POINT as Point | undefined;
const killedBefore = new Set((process.env.KILLED_BEFORE ?? '').split(',')); // each order is the target only once
const isTarget = (at: Point, orderId: string) => point === at && !killedBefore.has(orderId);

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const tell = (line: AppLine) => writeSync(1, `${JSON.stringify(line)}\n`);

/**
 * Freezes the whole process: no code, timer or answer runs after this line. The runner then kills it.
 * A self-kill would work too, but on Windows it looks the same as a normal crash (exit code 1).
 */
function waitToBeKilled(orderId: string, proof: { waitedMs?: number; refundId?: string; stateInside?: string } = {}): void {
  tell({ event: 'at-kill-point', point: point!, orderId, ...proof });
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
}

/** Every test message is "cancel <order>". The answer is always a small refund that needs no person. */
const decider: Decider = {
  read: async () => ({ form: {}, model: null, promptVersion: null, latencyMs: null, costUsd: null }),
  decide: async (_tx, message) => {
    const orderId = message.text.replace('cancel ', '');
    return {
      reply: `Order ${orderId} is cancelled. We are sending your refund.`,
      actions: [{ type: 'refund', order_id: orderId }],
      policyVersion: null,
      audit: { actorType: 'code', actor: 'kill-test', action: 'cancel_order' },
      cancel: { orderId, seenStatus: 'placed' },
      refund: { orderId, state: 'ready', needsPerson: false, reason: 'kill test', language: 'english' },
    };
  },
};

const config = loadConfig();
const module = AppModule.with(config);
module.providers!.push({ provide: DECIDER, useValue: decider });
const app = await NestFactory.create(module, { logger: ['error'] });
const db = app.get(Db);
const payments = app.get(PaymentsClient);
const worker = app.get(RefundWorker);

// Point A: finishMessage has written everything, but the transaction is not committed.
const asCustomer = db.asCustomer.bind(db);
db.asCustomer = (brand, phone, work) => asCustomer(brand, phone, async (tx) => {
  const refunds = async () => (await tx.query<{ order_id: string }>('select order_id from refunds')).rows; // this customer's own
  const before = (await refunds()).length;
  const result = await work(tx);
  const after = await refunds();
  if (after.length > before && isTarget('A', after[0]!.order_id)) waitToBeKilled(after[0]!.order_id);
  return result;
});

// Points B, C and D: before, during and after the call to the provider.
const pay = payments.pay.bind(payments);
payments.pay = async (brand, orderId, amount, key) => {
  if (brand === 'internal-test') return pay(brand, orderId, amount, key); // the BDT 1 marker is not a customer's refund
  if (isTarget('B', orderId)) waitToBeKilled(orderId);
  const started = Date.now();
  let answered = false;
  const answer = pay(brand, orderId, amount, key).finally(() => { answered = true; });
  if (isTarget('C', orderId)) void watchForStall();
  const { refund } = await answer;
  if (refund && isTarget('D', orderId)) waitToBeKilled(orderId, { refundId: refund.refund_id });
  return answer;

  /** A stall: the provider lists the refund, but after a full second we still have no answer. */
  async function watchForStall(): Promise<void> {
    while (!answered) {
      await sleep(100);
      const seen = await payments.lookup(brand, orderId);
      const waitedMs = Date.now() - started;
      if (!answered && seen?.length === 1 && waitedMs >= 1_000) waitToBeKilled(orderId, { waitedMs });
    }
  }
};

// Point E: the confirm transaction has changed the state. The customer's news comes next, then the commit.
type Write = (tx: PoolClient, refund: ClaimedRefund, state: string, change: unknown) => Promise<boolean>;
const inside = worker as unknown as { write: Write }; // "write" is private
const write = inside.write.bind(worker);
inside.write = async (tx, refund, state, change) => {
  const written = await write(tx, refund, state, change);
  if (written && state === 'confirmed' && isTarget('E', refund.order_id)) {
    const row = (await tx.query('select state from refunds where brand = $1 and order_id = $2', [refund.brand, refund.order_id])).rows[0];
    waitToBeKilled(refund.order_id, { stateInside: row.state });
  }
  return written;
};

// From here on, the same steps as src/main.ts.
await db.waitForSchema();
await db.assertSafeRoles();
await app.listen(config.port, '127.0.0.1');
worker.start();
app.get(MessagePickup).start();
tell({ event: 'ready', port: (app.getHttpServer().address() as AddressInfo).port });
