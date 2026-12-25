import { Inject, Injectable } from '@nestjs/common';
import { Db } from '../db/db.js';

export interface AuditRow {
  id: string;
  at: Date;
  phone: string | null;
  event_id: string | null;
  order_id: string | null;
  actor_type: 'model' | 'code' | 'staff' | 'worker';
  actor: string;
  action: string;
  inputs: Record<string, unknown>;
  policy_version: number | null;
  policy_starts_at: Date | null;
  model: string | null;
  prompt_version: string | null;
  /** The message that led to it, and our reply. Empty when it was not about one message. */
  text: string | null;
  reply: string | null;
}
export interface AuditPage { rows: AuditRow[]; older: string | null }

export const AUDIT_PAGE = 50;

/** Reads the audit. Nothing in the app can change it: no database role may update or delete there. */
@Injectable()
export class AuditData {
  constructor(@Inject(Db) private readonly db: Db) {}

  /**
   * Newest first. `search` is an order ID or an event ID, or empty for everything of this brand.
   * An order also finds messages that only named it, such as a question about its status.
   */
  async list(brand: string, search: string, before: string): Promise<AuditPage> {
    const olderThan = /^\d{1,18}$/.test(before) ? before : null;
    // Only a real order ID ever becomes a pattern. Null matches nothing.
    const named = /^ORD-\d+$/i.test(search) ? `(^|[^0-9a-z])${search}($|[^0-9])` : null;
    const rows = await this.db.asStaff(brand, async (tx) => (await tx.query<AuditRow>(`
      select a.id, a.at, a.phone, a.event_id, a.order_id, a.actor_type, a.actor, a.action, a.inputs, a.policy_version, p.starts_at as policy_starts_at,
             a.model, a.prompt_version, m.text, m.reply
        from audit a
        left join messages m on m.brand = a.brand and m.event_id = a.event_id and m.phone = a.phone and a.actor_type = 'code'
        left join policies p on p.brand = a.brand and p.version = a.policy_version
       where a.brand = $1 and ($2::bigint is null or a.id < $2::bigint)
         and ($3 = '' or a.event_id = $3 or a.order_id = upper($3)
              or m.text ~* $4)
       order by a.id desc limit $5`, [brand, olderThan, search, named, AUDIT_PAGE + 1])).rows);
    const shown = rows.slice(0, AUDIT_PAGE);
    return { rows: shown, older: rows.length > AUDIT_PAGE ? shown.at(-1)!.id : null };
  }
}
