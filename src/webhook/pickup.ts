import { type BeforeApplicationShutdown, Inject, Injectable, Optional } from '@nestjs/common';
import { Db } from '../db/db.js';
import type { CustomerMessage } from './event.js';
import { type Decision, finishMessage, type HeldMessage } from './finish.js';
import { MESSAGE_LEASE_SECONDS } from './messages.store.js';

/** Reads one message and says what to do. It must not change anything itself: finishMessage does that. */
export type Decider = (message: CustomerMessage) => Promise<Decision>;
export const DECIDER = Symbol('DECIDER');

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Finishes messages that nobody finished, for example because the app stopped halfway.
 * Without a decider it stays off, so messages simply wait in the table.
 */
@Injectable()
export class MessagePickup implements BeforeApplicationShutdown {
  /** Tests make these shorter. */
  readonly timings = { leaseMs: MESSAGE_LEASE_SECONDS * 1_000, idleMs: 1_000 };
  private loop: Promise<void> | null = null;
  private stopping = false;

  constructor(
    @Inject(Db) private readonly db: Db,
    @Optional() @Inject(DECIDER) private readonly decide?: Decider,
  ) {}

  /** False means it stays off, because there is no decider yet. */
  start(): boolean {
    if (!this.decide) return false;
    this.stopping = false;
    this.loop ??= this.run();
    return true;
  }

  async stop(): Promise<void> {
    this.stopping = true;
    await this.loop;
    this.loop = null;
  }

  beforeApplicationShutdown(): Promise<void> {
    return this.stop();
  }

  private async run(): Promise<void> {
    while (!this.stopping) {
      try {
        if (!(await this.step())) await sleep(this.timings.idleMs);
      } catch (e) {
        // Only the message: the error's other fields can hold the customer's text. The lease ends, then we try again.
        console.error(`Message pickup: ${(e as Error).message}`);
        await sleep(this.timings.idleMs);
      }
    }
  }

  /** Works on one message that is due. False means there was none. */
  async step(): Promise<boolean> {
    if (!this.decide) return false;
    const held = await this.claim();
    if (!held) return false;
    const message = await this.read(held);
    if (!message) return true; // finished by its first holder in the meantime
    const decision = await this.decide(message); // may take seconds, so no transaction is open here
    await this.db.asCustomer(held.brand, held.phone, (tx) => finishMessage(tx, held, decision));
    return true;
  }

  /** The pickup role finds messages of every customer, but it cannot read their text. */
  claim(): Promise<HeldMessage | undefined> {
    return this.db.asPickup(async (tx) => (await tx.query<HeldMessage>(`
      with due as materialized ( -- run once, so "limit 1" really takes one
        select brand, event_id from messages
         where state <> 'done' and next_at <= now()
         order by next_at limit 1 for update skip locked)
      update messages m
         set attempts = m.attempts + 1, lease_token = m.lease_token + 1, next_at = now() + $1 * interval '1 millisecond'
        from due
       where m.brand = due.brand and m.event_id = due.event_id
      returning m.brand, m.event_id as "eventId", m.phone, m.lease_token as "leaseToken"`, [this.timings.leaseMs])).rows[0]);
  }

  /** Reads the text as the customer, so row-level security still applies. */
  private read(held: HeldMessage): Promise<CustomerMessage | undefined> {
    return this.db.asCustomer(held.brand, held.phone, async (tx) => {
      const row = (await tx.query<{ seq: string; sent_at: Date; text: string }>(`
        select seq, sent_at, text from messages
         where brand = $1 and event_id = $2 and state = 'received'`, [held.brand, held.eventId])).rows[0];
      // seq was checked to be a safe whole number before it was saved.
      return row && { eventId: held.eventId, brand: held.brand, phone: held.phone, seq: Number(row.seq), sentAt: row.sent_at, text: row.text };
    });
  }
}
