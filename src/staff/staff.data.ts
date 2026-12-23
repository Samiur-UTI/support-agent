import { Inject, Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { Db } from '../db/db.js';
import { RefundActions, type RefundForStaff } from '../refunds/refund.actions.js';
import { writeAudit } from '../refunds/refund.records.js';
import type { TaskResult } from './notices.js';

/** What a person needs to see about the order before deciding. Everything is empty when a task names no known order. */
export interface OrderFacts {
  item: string | null;
  total_bdt: number | null;
  payment: string | null;
  order_date: string | null;
  order_status: string | null;
  address: string | null;
  problems: string[] | null;
  /** What the customer wrote. */
  message: string | null;
}
export type RefundRow = RefundForStaff & OrderFacts;
export interface TaskRow extends OrderFacts { id: string; phone: string; kind: string; order_id: string | null; note: string; created_at: Date }
export interface OutboxRow { phone: string; order_id: string | null; kind: string; body: string; created_at: Date }

const FACTS = `o.item, o.total_bdt, o.payment, o.order_date::text, o.status as order_status, o.address, o.problems, m.text as message`;
const NO_FACTS: OrderFacts = {
  item: null, total_bdt: null, payment: null, order_date: null, order_status: null, address: null, problems: null, message: null,
};
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** What the staff pages read, and the "done" button. `brand` and `username` must come from the login session. */
@Injectable()
export class StaffData {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(RefundActions) private readonly refundActions: RefundActions,
  ) {}

  async refunds(brand: string): Promise<RefundRow[]> {
    const refunds = await this.refundActions.list(brand);
    const facts = await this.db.asStaff(brand, async (tx) => (await tx.query<OrderFacts & { order_id: string }>(`
      select r.order_id, ${FACTS}
        from refunds r
        join orders o on o.brand = r.brand and o.order_id = r.order_id
        left join messages m on m.brand = r.brand and m.event_id = r.source_event_id and m.phone = r.phone
       where r.brand = $1 and r.order_id = any($2)`, [brand, refunds.map((r) => r.order_id)])).rows);
    const byOrder = new Map(facts.map((f) => [f.order_id, f]));
    return refunds.map((r) => ({ ...NO_FACTS, ...byOrder.get(r.order_id), ...r }));
  }

  openTasks(brand: string): Promise<TaskRow[]> {
    // The order must belong to the same phone. A customer can write any order ID, and it may be someone else's.
    return this.db.asStaff(brand, async (tx) => (await tx.query<TaskRow>(`
      select t.id, t.phone, t.kind, t.order_id, t.note, t.created_at, ${FACTS}
        from tasks t
        left join orders o on o.brand = t.brand and o.order_id = t.order_id and o.phone = t.phone
        left join messages m on m.brand = t.brand and m.event_id = t.event_id and m.phone = t.phone
       where t.brand = $1 and t.state = 'open'
       order by t.created_at, t.id`, [brand])).rows);
  }

  finishTask(brand: string, id: string, username: string): Promise<TaskResult> {
    if (!UUID.test(id)) return Promise.resolve({ ok: false, first: null });
    return this.db.asStaff(brand, async (tx): Promise<TaskResult> => {
      // The state is part of the update, so of two clicks only the first one counts.
      const task = (await tx.query<{ phone: string; kind: string; order_id: string | null; event_id: string | null }>(`
        update tasks set state = 'done', done_by = $3, done_at = now()
         where brand = $1 and id = $2 and state = 'open'
        returning phone, kind, order_id, event_id`, [brand, id, username])).rows[0];
      if (!task) return { ok: false, first: await this.whoFinished(tx, brand, id) };
      // The order ID goes into the inputs, not into its own column. RefundActions reads the newest staff row of an order
      // to say who decided on the refund first, and a finished task is not such a decision.
      await writeAudit(tx, {
        brand, phone: task.phone, eventId: task.event_id ?? undefined, actorType: 'staff', actor: username, action: 'task_done',
        inputs: { task_id: id, kind: task.kind, order_id: task.order_id },
      });
      return { ok: true };
    });
  }

  private async whoFinished(tx: PoolClient, brand: string, id: string): Promise<{ by: string; at: Date } | null> {
    return (await tx.query<{ by: string; at: Date }>(
      `select done_by as by, done_at as at from tasks where brand = $1 and id = $2 and state = 'done'`, [brand, id])).rows[0] ?? null;
  }

  outbox(brand: string): Promise<OutboxRow[]> {
    return this.db.asStaff(brand, async (tx) => (await tx.query<OutboxRow>(
      `select phone, order_id, kind, body, created_at from outbox
        where brand = $1 order by created_at desc, id limit 100`, [brand])).rows);
  }
}
