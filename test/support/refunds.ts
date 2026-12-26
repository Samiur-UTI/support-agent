import type { Client } from 'pg';
import { Db } from '../../src/db/db.js';
import { PaymentsClient } from '../../src/payments/payments.client.js';
import { RefundActions } from '../../src/refunds/refund.actions.js';
import { RefundWorker } from '../../src/refunds/refund.worker.js';
import { testConfig } from './config.js';
import { freshDatabase } from './database.js';
import { ScriptedProvider } from './provider.js';

export const RINA = '+8801711000001';

/** A fresh database, a provider that follows a script, and the real refund code between them. */
export async function refundSetup(paymentsUrl?: string) {
  const { name, owner, drop } = await freshDatabase();
  const provider = new ScriptedProvider();
  const providerUrl = paymentsUrl ?? (await provider.start());
  const config = testConfig({ paymentsUrl: providerUrl }, name);
  const db = new Db(config);

  /** Two of these behave like two copies of the app. */
  const newWorker = () => {
    const payments = new PaymentsClient(config);
    Object.assign(payments.timeouts, { lookupMs: 500, payMs: 300 });
    const worker = new RefundWorker(db, payments);
    Object.assign(worker.timings, { leaseMs: 5_000, idleMs: 10, afterErrorMs: 10, lookupRetryMs: 0, markerRetryMs: 1, backoffMs: () => 0 });
    return worker;
  };
  const actions = new RefundActions(db, new PaymentsClient(config));

  return {
    owner, db, provider, providerUrl, actions, newWorker, worker: newWorker(),
    close: async () => { await db.onApplicationShutdown(); if (!paymentsUrl) await provider.close(); await drop(); },
  };
}

export async function clean(owner: Client): Promise<void> {
  await owner.query('truncate orders, messages, refunds, tasks, audit, outbox, markers, staff_sessions, staff_accounts, policies, refund_reports cascade');
  await owner.query(`insert into staff_accounts (username, brand, password_hash)
                     values ('nadia', 'aurora', 'x'), ('tariq', 'aurora', 'x'), ('bina', 'bytekart', 'x')`);
}

export interface NewRefund { id?: string; brand?: string; amount?: number; state?: string; needsPerson?: boolean; language?: string }

export async function addOrder(owner: Client, id = 'ORD-1', amount = 1500, brand = 'aurora', phone = RINA): Promise<void> {
  await owner.query(`insert into orders (brand, order_id, phone, item, qty, total_bdt, status, payment, raw)
                     values ($1, $2, $3, 'Thing', 1, $4, 'placed', 'bKash', '{}')`, [brand, id, phone, amount]);
}

export async function addRefund(owner: Client, r: NewRefund = {}): Promise<void> {
  const { id = 'ORD-1', brand = 'aurora', amount = 1500, state = 'ready', needsPerson = false, language = 'english' } = r;
  await addOrder(owner, id, amount, brand);
  await owner.query(`insert into refunds (brand, order_id, phone, amount_bdt, state, reason, needs_person, language)
                     values ($1, $2, $3, $4, $5, 'test', $6, $7)`, [brand, id, RINA, amount, state, needsPerson, language]);
}
