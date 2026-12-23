import { Inject, Injectable } from '@nestjs/common';
import { Db } from '../db/db.js';
import { contentHash, type CustomerMessage } from './event.js';

export interface SavedMessage {
  state: 'received' | 'done';
  reply: string | null;
  actions: unknown[] | null;
  policy_version: number | null;
}

/** While this lasts, the request that saved the message owns it. After that, a restarted app may pick it up. */
export const MESSAGE_LEASE_SECONDS = 30;

@Injectable()
export class MessagesStore {
  constructor(@Inject(Db) private readonly db: Db) {}

  /** Saves a new message, or finds the earlier copy. `clash` means the event ID belongs to a different message. */
  save(m: CustomerMessage): Promise<SavedMessage | 'clash'> {
    const hash = contentHash(m);
    return this.db.asCustomer(m.brand, m.phone, async (tx) => {
      // Two copies at once: the second waits here until the first is saved, then inserts nothing.
      const added = await tx.query(
        `insert into messages (brand, event_id, phone, seq, sent_at, text, content_hash, next_at)
         values ($1, $2, $3, $4, $5, $6, $7, now() + $8 * interval '1 second')
         on conflict do nothing`,
        [m.brand, m.eventId, m.phone, m.seq, m.sentAt, m.text, hash, MESSAGE_LEASE_SECONDS],
      );
      if (added.rowCount) return { state: 'received', reply: null, actions: null, policy_version: null };

      const { rows } = await tx.query<SavedMessage>(
        `select state, reply, actions, policy_version from messages
          where brand = $1 and event_id = $2 and content_hash = $3`,
        [m.brand, m.eventId, hash],
      );
      // No row: other text, or another customer's event, which row-level security hides. Both get the same answer.
      return rows[0] ?? 'clash';
    });
  }
}
