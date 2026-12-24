import { type BeforeApplicationShutdown, Inject, Injectable } from '@nestjs/common';
import { Db } from '../db/db.js';
import { MESSAGE_LEASE_SECONDS } from './messages.store.js';
import { type ClaimedMessage, MessageProcessor } from './process.js';

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Finishes messages that nobody finished, for example because the app stopped halfway.
 * Without a decider it stays off, so messages simply wait in the table.
 */
@Injectable()
export class MessagePickup implements BeforeApplicationShutdown {
  /** Tests make these smaller. Four loops, so a full table after a crash does not wait for one slow message. */
  readonly timings = { leaseMs: MESSAGE_LEASE_SECONDS * 1_000, idleMs: 1_000, loops: 4 };
  private loops: Promise<void>[] = [];
  private stopping = false;

  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(MessageProcessor) private readonly processor: MessageProcessor,
  ) {}

  /** False means it stays off, because there is no decider yet. */
  start(): boolean {
    if (!this.processor.ready) return false;
    this.stopping = false;
    if (!this.loops.length) this.loops = Array.from({ length: this.timings.loops }, () => this.run());
    return true;
  }

  async stop(): Promise<void> {
    this.stopping = true;
    await Promise.all(this.loops);
    this.loops = [];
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
    if (!this.processor.ready) return false;
    const held = await this.claim();
    if (!held) return false;
    await this.processor.handle(held);
    return true;
  }

  /** The pickup role finds messages of every customer, but it cannot read their text. */
  claim(): Promise<ClaimedMessage | undefined> {
    return this.db.asPickup(async (tx) => (await tx.query<ClaimedMessage>(`
      with due as materialized ( -- run once, so "limit 1" really takes one
        select brand, event_id from messages
         where state <> 'done' and next_at <= now()
         order by next_at limit 1 for update skip locked)
      update messages m
         set attempts = m.attempts + 1, lease_token = m.lease_token + 1, next_at = now() + $1 * interval '1 millisecond'
        from due
       where m.brand = due.brand and m.event_id = due.event_id
      returning m.brand, m.event_id as "eventId", m.phone, m.lease_token as "leaseToken", m.attempts`, [this.timings.leaseMs])).rows[0]);
  }
}
