import { type BeforeApplicationShutdown, Inject, Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { CONFIG, type Config } from '../config.js';
import { Db } from '../db/db.js';
import { PaymentsClient, type ProviderRefund } from '../payments/payments.client.js';
import { PROVIDER_ALREADY_SHOWS, type RefundFacts, type RefundState, tellCustomer, writeAudit } from './refund.records.js';

/** A claimed refund. PostgreSQL's bigint arrives as text, so lease_token and marker_id are strings. */
export interface ClaimedRefund extends RefundFacts {
  attempts: number;
  uncertain: boolean;
  marker_id: string | null;
  lease_token: string;
}

interface Marker { id: string; order_id: string }

interface Change {
  waitMs?: number;
  note?: string;
  providerRef?: string;
  uncertain?: boolean;
}

const SLOTS = 4; // refunds in flight at once, in all copies of the app together
const MAX_ATTEMPTS = 8;
const MARKER_BRAND = 'internal-test';
const MARKER_TRIES = 30;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Sends refunds, and never twice. Three rules do the work:
 * 1. Save "sending" before the call, so a crash leaves a trace.
 * 2. Always use the same key for the same refund, so the provider can recognise a repeat.
 * 3. After any unclear answer, believe only the provider's list, never a later "failed".
 */
@Injectable()
export class RefundWorker implements BeforeApplicationShutdown {
  /** Tests make these shorter. The lease must stay longer than the payment timeout (20 s). */
  readonly timings = {
    leaseMs: 25_000,
    idleMs: 250,
    afterErrorMs: 1_000,
    lookupRetryMs: 2_000,
    markerRetryMs: 300,
    /**
     * Twice as long after every refusal, up to a minute, so eight attempts survive an outage of about a minute.
     * Random, so that four slots don't knock at the same moment.
     */
    backoffMs: (attempt: number) => Math.min(60_000, 500 * 2 ** attempt) * (0.5 + Math.random() / 2),
  };

  private slots: Promise<void>[] = [];
  private stopping = false;
  private making: Promise<Marker | null> | null = null;

  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(PaymentsClient) private readonly payments: PaymentsClient,
    @Inject(CONFIG) private readonly config: Pick<Config, 'copies'> = { copies: 1 },
  ) {}

  /** Called by main.ts, not by Nest, so tests that only need the web part have no worker running. */
  start(): void {
    if (this.slots.length) return;
    this.stopping = false;
    this.slots = Array.from({ length: Math.max(1, Math.floor(SLOTS / this.config.copies)) }, () => this.runSlot());
  }

  /** Takes no new refund and waits for the ones in progress. */
  async stop(): Promise<void> {
    this.stopping = true;
    await Promise.all(this.slots);
    this.slots = [];
  }

  /** Nest runs this before the database pools close. */
  beforeApplicationShutdown(): Promise<void> {
    return this.stop();
  }

  private async runSlot(): Promise<void> {
    while (!this.stopping) {
      try {
        if (!(await this.step())) await sleep(this.timings.idleMs);
      } catch (e) {
        // The refund keeps its saved state. When its lease ends, a slot picks it up again.
        console.error(`Refund worker: ${(e as Error).message}`);
        await sleep(this.timings.afterErrorMs);
      }
    }
  }

  /** Works on one refund that is due. False means there was none. */
  async step(): Promise<boolean> {
    const refund = await this.claim();
    if (!refund) return false;
    await this.handle(refund);
    return true;
  }

  /**
   * Takes one due refund. This also finds refunds whose worker died, because their lease has passed.
   * If it died while "sending", the money may have moved, so the refund becomes uncertain.
   */
  claim(): Promise<ClaimedRefund | undefined> {
    return this.db.asWorker(async (tx) => (await tx.query<ClaimedRefund>(`
      with due as materialized ( -- run once, so "limit 1" really takes one
        select brand, order_id, state from refunds
         where state in ('ready', 'sending', 'unknown') and next_at <= now()
         order by next_at limit 1 for update skip locked)
      update refunds r
         set lease_token = r.lease_token + 1,
             next_at = now() + $1 * interval '1 millisecond',
             uncertain = r.uncertain or due.state = 'sending'
        from due
       where r.brand = due.brand and r.order_id = due.order_id
      returning r.brand, r.order_id, r.phone, r.amount_bdt, r.language, r.attempts, r.uncertain, r.marker_id, r.lease_token`,
    [this.timings.leaseMs])).rows[0]);
  }

  /** Everything we do for one claimed refund. No transaction is open while we wait for the provider. */
  async handle(refund: ClaimedRefund): Promise<void> {
    // 1. Ask first. Another system, or our own lost attempt, may have paid already.
    const seen = await this.payments.lookup(refund.brand, refund.order_id);
    if (seen === null) return this.tryLater(refund, this.timings.lookupRetryMs);
    if (seen.length > 0) return this.explain(refund, seen);

    // 2. "Not found" is only true if the provider still remembers the time of our first unclear attempt.
    if (refund.uncertain) {
      const remembers = await this.stillRemembers(refund.marker_id);
      if (remembers === null) return this.tryLater(refund, this.timings.lookupRetryMs);
      if (!remembers) return this.giveToPerson(refund, 'the provider restarted and forgot, so we cannot tell if it paid');
    }
    if (refund.attempts >= MAX_ATTEMPTS) return this.giveToPerson(refund, `not paid after ${MAX_ATTEMPTS} attempts`);
    const marker = await this.currentMarker();
    if (!marker) return this.tryLater(refund, this.timings.lookupRetryMs);

    // 3. Save first. If we die after this line, the refund comes back as uncertain.
    if (!(await this.saveSending(refund, marker))) return; // paused, or another worker has it now
    const sent = { ...refund, attempts: refund.attempts + 1 };

    // 4. Pay, always with the same key.
    const answer = await this.payments.pay(sent.brand, sent.order_id, sent.amount_bdt, `refund:${sent.brand}:${sent.order_id}`);

    // 5. Believe only a clear answer.
    if (answer.refund && isThisRefund(answer.refund, sent)) return this.confirm(sent, answer.refund.refund_id, 'answer');
    if (answer.status === 429 || answer.status === 500) return this.tryLater(sent, this.timings.backoffMs(sent.attempts));
    if (answer.status === 400) return this.giveToPerson(sent, 'the provider says the request is wrong');
    if (answer.status === 409) return this.giveToPerson(sent, 'the key was already used with other data');
    await this.save(sent, 'unknown', { uncertain: true, waitMs: this.timings.backoffMs(sent.attempts) }); // the next claim looks it up
  }

  /** The provider lists a refund for this order. It is ours only if we tried, and the amount fits. */
  private explain(refund: ClaimedRefund, seen: ProviderRefund[]): Promise<void> {
    if (seen.length > 1) return this.giveToPerson(refund, `${PROVIDER_ALREADY_SHOWS} more than one refund`);
    // "Try again" sets attempts to 0 but keeps uncertain, so either one shows that we tried.
    const weTried = refund.attempts > 0 || refund.uncertain;
    if (weTried && isThisRefund(seen[0]!, refund)) return this.confirm(refund, seen[0]!.refund_id, 'lookup');
    return this.giveToPerson(refund, `${PROVIDER_ALREADY_SHOWS} a refund we did not expect`);
  }

  // ---------- saving ----------

  /** Writes a new state, but only while we still hold the lease. False means we lost it and nothing changed. */
  private async write(tx: PoolClient, refund: ClaimedRefund, state: RefundState, c: Change): Promise<boolean> {
    const done = await tx.query(`
      update refunds
         set state = $4, next_at = now() + $5 * interval '1 millisecond', uncertain = $6,
             note = coalesce($7, note), provider_ref = coalesce($8, provider_ref), updated_at = now()
       where brand = $1 and order_id = $2 and lease_token = $3`,
    [refund.brand, refund.order_id, refund.lease_token, state, c.waitMs ?? 0, c.uncertain ?? refund.uncertain, c.note, c.providerRef]);
    return done.rowCount === 1;
  }

  private async save(refund: ClaimedRefund, state: RefundState, change: Change): Promise<void> {
    await this.db.asWorker((tx) => this.write(tx, refund, state, change));
  }

  private tryLater(refund: ClaimedRefund, waitMs: number): Promise<void> {
    // Once uncertain, always uncertain: a clear "failed" now says nothing about the earlier attempt.
    return this.save(refund, refund.uncertain ? 'unknown' : 'ready', { waitMs });
  }

  private saveSending(refund: ClaimedRefund, marker: Marker): Promise<boolean> {
    return this.db.asWorker(async (tx) => (await tx.query(`
      update refunds
         set state = 'sending', attempts = attempts + 1, updated_at = now(),
             next_at = now() + $4 * interval '1 millisecond',
             marker_id = case when uncertain then marker_id else $5 end -- keep the marker of the first unclear attempt
       where brand = $1 and order_id = $2 and lease_token = $3`,
    [refund.brand, refund.order_id, refund.lease_token, this.timings.leaseMs, marker.id])).rowCount === 1);
  }

  /** State, news for the customer and audit are saved together, or not at all. */
  private async confirm(refund: ClaimedRefund, providerRef: string, provenBy: 'answer' | 'lookup'): Promise<void> {
    await this.db.asWorker(async (tx) => {
      if (!(await this.write(tx, refund, 'confirmed', { providerRef }))) return;
      await tellCustomer(tx, refund);
      await this.audit(tx, refund, 'refund_confirmed', { proven_by: provenBy, provider_ref: providerRef });
    });
  }

  private async giveToPerson(refund: ClaimedRefund, note: string): Promise<void> {
    await this.db.asWorker(async (tx) => {
      if (!(await this.write(tx, refund, 'needs_review', { note }))) return;
      await this.audit(tx, refund, 'refund_needs_review', { note });
    });
  }

  private audit(tx: PoolClient, refund: ClaimedRefund, action: string, more: Record<string, unknown>): Promise<void> {
    return writeAudit(tx, {
      brand: refund.brand, phone: refund.phone, orderId: refund.order_id, actorType: 'worker', actor: 'refund-worker', action,
      inputs: { amount_bdt: refund.amount_bdt, attempts: refund.attempts, uncertain: refund.uncertain, ...more },
    });
  }

  // ---------- memory marker ----------
  // The provider keeps its records in memory. One BDT 1 refund for a test brand shows whether it still has them.

  /** Null means we could not ask. */
  private async isAlive(marker: Marker): Promise<boolean | null> {
    const seen = await this.payments.lookup(MARKER_BRAND, marker.order_id);
    return seen === null ? null : seen.length === 1;
  }

  private async stillRemembers(markerId: string | null): Promise<boolean | null> {
    const marker = await this.db.asWorker(async (tx) =>
      (await tx.query<Marker>('select id, order_id from markers where id = $1', [markerId])).rows[0]);
    return marker ? this.isAlive(marker) : false;
  }

  /** A marker the provider remembers right now. Null means: try again later. */
  private async currentMarker(): Promise<Marker | null> {
    const last = await this.db.asWorker(async (tx) =>
      (await tx.query<Marker>('select id, order_id from markers where ready order by id desc limit 1')).rows[0]);
    if (last) {
      const alive = await this.isAlive(last);
      if (alive === null) return null;
      if (alive) return last;
    }
    // Four slots can need a new marker at the same moment. They share one.
    this.making ??= this.makeMarker().finally(() => { this.making = null; });
    return this.making;
  }

  private async makeMarker(): Promise<Marker | null> {
    const marker = await this.db.asWorker(async (tx) =>
      (await tx.query<Marker>(`insert into markers (order_id) values ('MARKER-' || gen_random_uuid()) returning id, order_id`)).rows[0]!);
    for (let i = 0; i < MARKER_TRIES && !this.stopping; i += 1) {
      const answer = await this.payments.pay(MARKER_BRAND, marker.order_id, 1, `marker:${marker.order_id}`);
      if (answer.status === 200 || (await this.isAlive(marker))) {
        await this.db.asWorker((tx) => tx.query('update markers set ready = true where id = $1', [marker.id]));
        return marker;
      }
      await sleep(this.timings.markerRetryMs);
    }
    return null;
  }
}

function isThisRefund(provider: ProviderRefund, ours: RefundFacts): boolean {
  return provider.tenant === ours.brand && provider.order_id === ours.order_id && provider.amount_bdt === ours.amount_bdt;
}
