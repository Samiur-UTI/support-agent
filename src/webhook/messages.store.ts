import { Inject, Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { Db } from '../db/db.js';
import { contentHash, type CustomerMessage } from './event.js';

/** The stored answer, or the news that there is none yet. */
export interface SavedMessage {
  state: 'received' | 'done';
  reply: string | null;
  actions: unknown[] | null;
  policy_version: number | null;
  /** The day that version started, in Bangladesh. */
  policy_start_date: string | null;
}

/** While this lasts, the request that saved the message owns it. After that, a restarted app may pick it up. */
export const MESSAGE_LEASE_SECONDS = 30;

const SELECT = `select state, reply, actions, policy_version, (
  select to_char(p.starts_at at time zone 'Asia/Dhaka', 'YYYY-MM-DD') from policies p
   where p.brand = messages.brand and p.version = messages.policy_version) as policy_start_date from messages`;

@Injectable()
export class MessagesStore {
  constructor(@Inject(Db) private readonly db: Db) {}

  /** Saves a new message, or finds the earlier copy. `clash` means the event ID belongs to a different message. */
  /** With `queued`, the sender gets the holding text at once, and pickup may take the message right away. */
  save(m: CustomerMessage, queued = false): Promise<(SavedMessage & { isNew: boolean }) | 'clash'> {
    const hash = contentHash(m);
    return this.db.asCustomer(m.brand, m.phone, async (tx) => {
      // Two copies at once: the second waits here until the first is saved, then inserts nothing.
      const added = await tx.query(
        `insert into messages (brand, event_id, phone, seq, sent_at, text, content_hash, next_at, holding_sent_at)
         values ($1, $2, $3, $4, $5, $6, $7, now() + $8 * interval '1 second', case when $9 then now() end)
         on conflict do nothing`,
        [m.brand, m.eventId, m.phone, m.seq, m.sentAt, m.text, hash, queued ? 0 : MESSAGE_LEASE_SECONDS, queued],
      );
      if (added.rowCount) return { isNew: true, state: 'received', reply: null, actions: null, policy_version: null, policy_start_date: null };

      const { rows } = await tx.query<SavedMessage>(
        `${SELECT}
          where brand = $1 and event_id = $2 and content_hash = $3`,
        [m.brand, m.eventId, hash],
      );
      // No row: other text, or another customer's event, which row-level security hides. Both get the same answer.
      return rows[0] ? { isNew: false, ...rows[0] } : 'clash';
    });
  }

  /** Whether this very message was saved before. */
  async has(m: CustomerMessage): Promise<boolean> {
    return this.db.asCustomer(m.brand, m.phone, async (tx) => (await tx.query(
      'select 1 from messages where brand = $1 and event_id = $2 and content_hash = $3', [m.brand, m.eventId, contentHash(m)])).rowCount === 1);
  }

  find(m: CustomerMessage): Promise<SavedMessage> {
    return this.db.asCustomer(m.brand, m.phone, (tx) => read(tx, m));
  }

  /**
   * Call it before sending a holding text. It writes down that the real answer must follow later.
   * If the answer was saved just now, nothing is written and the answer comes back instead.
   */
  findOrHold(m: CustomerMessage): Promise<SavedMessage> {
    return this.db.asCustomer(m.brand, m.phone, async (tx) => {
      await tx.query(`
        update messages set holding_sent_at = coalesce(holding_sent_at, now())
         where brand = $1 and event_id = $2 and state = 'received'`, [m.brand, m.eventId]);
      return read(tx, m);
    });
  }
}

async function read(tx: PoolClient, m: CustomerMessage): Promise<SavedMessage> {
  const row = (await tx.query<SavedMessage>(
    `${SELECT} where brand = $1 and event_id = $2`, [m.brand, m.eventId])).rows[0];
  if (!row) throw new Error('A saved message is gone');
  return row;
}
