import { setTimeout as sleep } from 'node:timers/promises';
import { type BeforeApplicationShutdown, Inject, Injectable } from '@nestjs/common';
import { BRANDS } from '../config.js';
import { Db } from '../db/db.js';
import { PaymentsClient, type ProviderRefund } from '../payments/payments.client.js';
import type { RefundState } from './refund.records.js';

export type ProblemKind = 'paid_twice' | 'paid_not_confirmed' | 'not_at_provider' | 'other_payment' | 'not_finished';
export interface Problem { order_id: string; kind: ProblemKind; ours_bdt: number; provider_bdt: number }

export interface RefundToCheck {
  brand: string;
  order_id: string;
  amount_bdt: number;
  state: RefundState;
  provider_ref: string | null;
  /** Staff paid it another way, so the provider may show nothing. */
  by_hand: boolean;
  /** Allowed to be paid for more than an hour. */
  old: boolean;
}

const sum = (paid: ProviderRefund[]) => paid.reduce((total, p) => total + p.amount_bdt, 0);

/** Compares one refund with the provider's list for that order. Null means they agree. */
export function compare(ours: RefundToCheck, paid: ProviderRefund[]): ProblemKind | null {
  if (paid.length > 1) return 'paid_twice';
  const [one] = paid;
  switch (ours.state) {
    case 'confirmed':
      if (ours.by_hand) return null;
      if (!one) return 'not_at_provider';
      return one.amount_bdt === ours.amount_bdt && one.refund_id === ours.provider_ref ? null : 'other_payment';
    case 'ready': case 'sending': case 'unknown':
      return ours.old ? 'not_finished' : null; // the worker is busy with it
    default:
      return one ? 'paid_not_confirmed' : null; // waiting, rejected or with a person: nothing should be paid
  }
}

/** Finished refunds stay in the report for a week. Unfinished ones stay until they are finished. */
const TO_CHECK = `
  select brand, order_id, amount_bdt, state, provider_ref, state = 'confirmed' and closed_by is not null as by_hand,
         coalesce(approved_at, created_at) < now() - interval '1 hour' as old
    from refunds`;
const RECENT = `where updated_at > now() - interval '7 days' or state not in ('confirmed', 'rejected')`;

/**
 * Once a day it asks the provider what it paid for each recent refund, and saves one report per brand.
 * It only reads: it never pays, and never changes a refund. A person decides what to do.
 */
@Injectable()
export class DailyReport implements BeforeApplicationShutdown {
  readonly timings = { everyMs: 5 * 60_000, askAgainMs: 2_000 };
  private readonly stopping = new AbortController();
  private running: Promise<void> | null = null;

  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(PaymentsClient) private readonly payments: PaymentsClient,
  ) {}

  /** Called by main.ts, like the refund worker. */
  start(): void {
    this.running ??= this.loop();
  }

  async beforeApplicationShutdown(): Promise<void> {
    this.stopping.abort();
    await this.running;
  }

  /** Looks often, because the app may be restarting at six o'clock. The saved report shows that today is done. */
  private async loop(): Promise<void> {
    const { signal } = this.stopping;
    while (!signal.aborted) {
      try {
        const day = await this.dueDay();
        if (day) await this.run(day);
      } catch (e) {
        console.error(`Daily refund report: ${(e as Error).message}`);
      }
      await sleep(this.timings.everyMs, undefined, { signal }).catch(() => {});
    }
  }

  /** Today in Bangladesh, from 06:00 on, while a brand has no report yet. */
  async dueDay(at: Date | null = null): Promise<string | null> {
    return this.db.asWorker(async (tx) => (await tx.query<{ day: string }>(`
      with clock as (select coalesce($1::timestamptz, now()) at time zone 'Asia/Dhaka' as here)
      select here::date::text as day from clock
       where extract(hour from here) >= 6
         and (select count(*) from refund_reports where day = here::date) < $2`, [at, BRANDS.length])).rows[0]?.day ?? null);
  }

  /** False means the provider did not answer every question. Then nothing is saved, and the next round starts again. */
  async run(day: string): Promise<boolean> {
    const reports = new Map(BRANDS.map((brand) => [brand as string, { checked: 0, confirmed: 0, provider: 0, problems: [] as Problem[] }]));
    const refunds = await this.db.asWorker(async (tx) => (await tx.query<RefundToCheck>(`${TO_CHECK} ${RECENT} order by brand, order_id`)).rows);
    for (const listed of refunds) {
      const report = reports.get(listed.brand);
      if (!report) continue;
      if (this.stopping.signal.aborted) return false;
      let ours = listed;
      let paid = await this.ask(ours);
      if (paid && compare(ours, paid)) {
        // The refund may have moved on since we read the list, so look at both sides once more.
        ours = await this.reload(ours);
        paid = await this.ask(ours);
      }
      if (!paid) {
        console.error('Daily refund report: the provider did not answer, so there is no report yet');
        return false;
      }
      report.checked += 1;
      report.confirmed += ours.state === 'confirmed' ? ours.amount_bdt : 0;
      report.provider += sum(paid);
      const kind = compare(ours, paid);
      if (kind) report.problems.push({ order_id: ours.order_id, kind, ours_bdt: ours.state === 'confirmed' ? ours.amount_bdt : 0, provider_bdt: sum(paid) });
    }
    await this.db.asWorker(async (tx) => {
      for (const [brand, r] of reports) {
        await tx.query(`insert into refund_reports (day, brand, checked, confirmed_bdt, provider_bdt, problems)
                        values ($1, $2, $3, $4, $5, $6) on conflict do nothing`,
        [day, brand, r.checked, r.confirmed, r.provider, JSON.stringify(r.problems)]);
      }
    });
    for (const [brand, r] of reports) if (r.problems.length) console.error(`Daily refund report: ${r.problems.length} problems for ${brand}`);
    return true;
  }

  /** One lost answer among thousands must not throw the whole report away. */
  private async ask(r: RefundToCheck): Promise<ProviderRefund[] | null> {
    for (let left = 2; ; left -= 1) {
      const paid = await this.payments.lookup(r.brand, r.order_id);
      if (paid || !left || this.stopping.signal.aborted) return paid;
      await sleep(this.timings.askAgainMs, undefined, { signal: this.stopping.signal }).catch(() => {});
    }
  }

  private reload(r: RefundToCheck): Promise<RefundToCheck> {
    return this.db.asWorker(async (tx) => (await tx.query<RefundToCheck>(`${TO_CHECK} where brand = $1 and order_id = $2`, [r.brand, r.order_id])).rows[0]!);
  }
}
