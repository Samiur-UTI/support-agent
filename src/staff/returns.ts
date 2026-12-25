import { Inject, Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { Db } from '../db/db.js';
import { lockCustomer } from '../db/lock.js';
import { AUTO_REFUND_LIMIT_BDT } from '../decide/rules.js';
import { type RefundFacts, tellCustomerWhyNot, writeAudit } from '../refunds/refund.records.js';
import type { TaskResult } from './notices.js';
import { OPEN_RETURN, UUID, whoFinished } from './staff.data.js';

export type ReturnResult = TaskResult | { ok: true; waitsForApproval: boolean } | { ok: false; why: 'text_missing' | 'no_open_return' };

interface ReturnTask extends RefundFacts { event_id: string | null; policy_version: number | null; can_finish: boolean }

/** What happens when the item comes back. `brand` and `username` must come from the login session. */
@Injectable()
export class Returns {
  constructor(@Inject(Db) private readonly db: Db) {}

  /** The item is here and in order. A small refund goes out now, under this person's name. A large one still needs an approval. */
  receive(brand: string, taskId: string, username: string): Promise<ReturnResult> {
    return this.finish(brand, taskId, username, async (tx, t) => {
      const large = t.amount_bdt > AUTO_REFUND_LIMIT_BDT;
      await tx.query(`
        insert into refunds (brand, order_id, phone, amount_bdt, state, needs_person, reason, language, source_event_id, policy_version, approved_by, approved_at)
        values ($1, $2, $3, $4, $5, true, 'The item came back, and staff checked it.', $6, $7, $8, $9, case when $9::text is not null then now() end)`,
      [t.brand, t.order_id, t.phone, t.amount_bdt, large ? 'awaiting_approval' : 'ready', t.language, t.event_id, t.policy_version, large ? null : username]);
      await this.audit(tx, t, taskId, username, 'return_received', { refund_state: large ? 'awaiting_approval' : 'ready' });
      return { ok: true, waitsForApproval: large };
    });
  }

  /** The item came back worn, or never came. The customer hears why, and the order can't open another refund by itself. */
  async refuse(brand: string, taskId: string, username: string, text: string): Promise<ReturnResult> {
    const reason = text.trim();
    if (!reason) return { ok: false, why: 'text_missing' };
    return this.finish(brand, taskId, username, async (tx, t) => {
      await tx.query(`
        insert into refunds (brand, order_id, phone, amount_bdt, state, needs_person, reason, language, source_event_id, policy_version, closed_by, reject_reason)
        values ($1, $2, $3, $4, 'rejected', true, 'The customer wanted to return the item.', $5, $6, $7, $8, $9)`,
      [t.brand, t.order_id, t.phone, t.amount_bdt, t.language, t.event_id, t.policy_version, username, reason]);
      await tellCustomerWhyNot(tx, t, reason);
      await this.audit(tx, t, taskId, username, 'return_refused', { reason });
      return { ok: true };
    });
  }

  /** Closes the task and does the rest in one transaction. A message of the same customer waits until it is finished. */
  private finish(
    brand: string, taskId: string, username: string, then: (tx: PoolClient, task: ReturnTask) => Promise<ReturnResult>,
  ): Promise<ReturnResult> {
    if (!UUID.test(taskId)) return Promise.resolve({ ok: false, first: null });
    return this.db.asStaff(brand, async (tx) => {
      const owner = (await tx.query<{ phone: string }>('select phone from tasks where brand = $1 and id = $2', [brand, taskId])).rows[0];
      if (!owner) return { ok: false, first: null };
      await lockCustomer(tx, brand, owner.phone); // everything that opens a refund holds this lock

      // The amount is the order's own, and the order must belong to the same customer.
      const task = (await tx.query<ReturnTask>(`
        select t.brand, t.phone, t.event_id, o.order_id, o.total_bdt as amount_bdt, m.policy_version,
               coalesce(m.form ->> 'language', 'english') as language, ${OPEN_RETURN} as can_finish
          from tasks t
          left join orders o on o.brand = t.brand and o.order_id = t.order_id and o.phone = t.phone
          left join messages m on m.brand = t.brand and m.event_id = t.event_id and m.phone = t.phone
         where t.brand = $1 and t.id = $2 and t.state = 'open' for update of t`, [brand, taskId])).rows[0];
      if (!task) return { ok: false, first: await whoFinished(tx, brand, taskId) };
      if (!task.can_finish) return { ok: false, why: 'no_open_return' };

      await tx.query(`update tasks set state = 'done', done_by = $3, done_at = now() where brand = $1 and id = $2`, [brand, taskId, username]);
      return then(tx, task);
    });
  }

  private audit(tx: PoolClient, t: ReturnTask, taskId: string, username: string, action: string, inputs: Record<string, unknown>) {
    return writeAudit(tx, {
      brand: t.brand, phone: t.phone, orderId: t.order_id, eventId: t.event_id ?? undefined, actorType: 'staff', actor: username, action,
      policyVersion: t.policy_version ?? undefined, inputs: { task_id: taskId, amount_bdt: t.amount_bdt, ...inputs },
    });
  }
}
