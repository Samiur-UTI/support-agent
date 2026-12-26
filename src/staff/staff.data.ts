import { Inject, Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { Problem } from '../refunds/daily.report.js';
import { Db } from '../db/db.js';
import { RefundActions, type RefundForStaff } from '../refunds/refund.actions.js';
import { writeAudit } from '../refunds/refund.records.js';
import type { Language } from '../refunds/refund.texts.js';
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
export interface LaterMessage { text: string; at: Date }
/** `waiting`: how many there are in all, also those that are not shown. `later`: what the same customer wrote after asking, oldest first. "Don't cancel" may be in there. */
export type RefundRow = RefundForStaff & OrderFacts & { later: LaterMessage[]; later_count: number; waiting: number };
export interface TaskRow extends OrderFacts { id: string; phone: string; kind: string; order_id: string | null; event_id: string | null; note: string; created_at: Date; is_open_return: boolean; language: Language | null; waiting: number }
export interface ReportRow { day: string; created_at: Date; checked: number; confirmed_bdt: number; provider_bdt: number; problems: Problem[]; late: boolean }
export interface OutboxRow { phone: string; order_id: string | null; kind: string; body: string; created_at: Date }

const FACTS = `o.item, o.total_bdt, o.payment, o.order_date::text, o.status as order_status, o.address, o.problems, m.text as message`;
const NO_FACTS: OrderFacts = {
  item: null, total_bdt: null, payment: null, order_date: null, order_status: null, address: null, problems: null, message: null,
};
const LATER_SHOWN = 5;
/** Cards of one kind on the first page. With thousands of them the page would be too big to open. */
const SHOWN = 50;
export const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * A return that staff can still finish: the order `o` of task `t` was paid and delivered, and has no refund yet.
 * Such a task can't simply be marked as done, or the customer's money would be forgotten.
 */
export const OPEN_RETURN = `(t.kind in ('return', 'return_check') and coalesce(
  o.status = 'delivered' and o.payment <> 'COD' and o.problems = '{}' and o.total_bdt > 0
  and not exists (select 1 from refunds r where r.brand = o.brand and r.order_id = o.order_id), false))`;

/** What the staff pages read, and the "done" button. `brand` and `username` must come from the login session. */
@Injectable()
export class StaffData {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(RefundActions) private readonly refundActions: RefundActions,
  ) {}

  async refunds(brand: string): Promise<RefundRow[]> {
    const refunds = await this.refundActions.list(brand, SHOWN);
    const facts = await this.db.asStaff(brand, async (tx) => (await tx.query<OrderFacts & { order_id: string; later: LaterMessage[]; later_count: number }>(`
      select r.order_id, ${FACTS}, l.later, l.later_count
        from refunds r
        join orders o on o.brand = r.brand and o.order_id = r.order_id
        left join messages m on m.brand = r.brand and m.event_id = r.source_event_id and m.phone = r.phone
        cross join lateral (
          select coalesce(json_agg(json_build_object('text', x.text, 'at', x.received_at) order by x.received_at) filter (where x.nth <= ${LATER_SHOWN}), '[]') as later,
                 count(*)::int as later_count
            from (select n.text, n.received_at, row_number() over (order by n.received_at desc) as nth from messages n
                   where n.brand = r.brand and n.phone = r.phone and n.received_at > coalesce(m.received_at, r.created_at)) x) l
       where r.brand = $1 and r.order_id = any($2)`, [brand, refunds.map((r) => r.order_id)])).rows);
    const byOrder = new Map(facts.map((f) => [f.order_id, f]));
    return refunds.map((r) => ({ ...NO_FACTS, later: [], later_count: 0, ...byOrder.get(r.order_id), ...r }));
  }

  openTasks(brand: string): Promise<TaskRow[]> {
    // The order must belong to the same phone. A customer can write any order ID, and it may be someone else's.
    return this.db.asStaff(brand, async (tx) => (await tx.query<TaskRow>(`
      select t.id, t.phone, t.kind, t.order_id, t.event_id, t.note, t.created_at, ${FACTS}, ${OPEN_RETURN} as is_open_return, count(*) over ()::int as waiting, m.form ->> 'language' as language
        from tasks t
        left join orders o on o.brand = t.brand and o.order_id = t.order_id and o.phone = t.phone
        left join messages m on m.brand = t.brand and m.event_id = t.event_id and m.phone = t.phone
       where t.brand = $1 and t.state = 'open'
       order by t.created_at, t.id limit $2`, [brand, SHOWN])).rows);
  }

  finishTask(brand: string, id: string, username: string): Promise<TaskResult> {
    if (!UUID.test(id)) return Promise.resolve({ ok: false, first: null });
    return this.db.asStaff(brand, async (tx): Promise<TaskResult> => {
      // The state is part of the update, so of two clicks only the first one counts.
      const task = (await tx.query<{ phone: string; kind: string; order_id: string | null; event_id: string | null }>(`
        update tasks set state = 'done', done_by = $3, done_at = now()
         where brand = $1 and id = $2 and state = 'open' and not exists (
           select 1 from tasks t join orders o on o.brand = t.brand and o.order_id = t.order_id and o.phone = t.phone
            where t.brand = $1 and t.id = $2 and ${OPEN_RETURN})
        returning phone, kind, order_id, event_id`, [brand, id, username])).rows[0];
      if (!task && (await tx.query(`select 1 from tasks where brand = $1 and id = $2 and state = 'open'`, [brand, id])).rowCount) {
        return { ok: false, why: 'open_return' };
      }
      if (!task) return { ok: false, first: await whoFinished(tx, brand, id) };
      await writeAudit(tx, {
        brand, phone: task.phone, orderId: task.order_id ?? undefined, eventId: task.event_id ?? undefined, actorType: 'staff', actor: username, action: 'task_done',
        inputs: { task_id: id, kind: task.kind },
      });
      return { ok: true };
    });
  }

  outbox(brand: string): Promise<OutboxRow[]> {
    return this.db.asStaff(brand, async (tx) => (await tx.query<OutboxRow>(
      `select phone, order_id, kind, body, created_at from outbox
        where brand = $1 order by created_at desc, id limit 100`, [brand])).rows);
  }

  /** Newest first. `late` means that yesterday's report is missing too. */
  reports(brand: string, limit = 30): Promise<ReportRow[]> {
    return this.db.asStaff(brand, async (tx) => (await tx.query<ReportRow>(`
      select day::text, created_at, checked, confirmed_bdt::float8, provider_bdt::float8, problems,
             day < (now() at time zone 'Asia/Dhaka')::date - 1 as late
        from refund_reports where brand = $1 order by refund_reports.day desc limit $2`, [brand, limit])).rows);
  }
}

export async function whoFinished(tx: PoolClient, brand: string, id: string): Promise<{ by: string; at: Date } | null> {
  return (await tx.query<{ by: string; at: Date }>(
    `select done_by as by, done_at as at from tasks where brand = $1 and id = $2 and state = 'done'`, [brand, id])).rows[0] ?? null;
}
