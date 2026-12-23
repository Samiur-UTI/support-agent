import { Inject, Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { Db } from '../db/db.js';
import { PaymentsClient } from '../payments/payments.client.js';
import { PROVIDER_ALREADY_SHOWS, type RefundFacts, type RefundState, tellCustomer, writeAudit } from './refund.records.js';

/** The decision that came before this one. `actor` is a username, or 'change-of-mind' when the customer stopped it. */
export interface EarlierDecision {
  actor: string;
  action: string;
  at: Date;
}

export type ActionResult =
  | { ok: true }
  | { ok: false; why: 'not_found' | 'text_missing' }
  /** The refund is not in a state that allows this action any more. */
  | { ok: false; why: 'too_late'; state: RefundState; first: EarlierDecision | null }
  /** Rejecting would tell the customer "no" although the money may have moved. */
  | { ok: false; why: 'may_already_be_paid' | 'provider_shows_a_payment' | 'provider_not_reachable' };

export interface RefundForStaff extends RefundFacts {
  state: RefundState;
  reason: string;
  note: string | null;
  attempts: number;
  may_already_be_paid: boolean;
  approved_by: string | null;
  created_at: Date;
}

interface CurrentRefund { state: RefundState; uncertain: boolean; lease_token: string }

const STUCK_MINUTES = 10;

/**
 * What staff can do with a refund. `username` must come from the login session, never from the request.
 * Every change names the state it expects. So of two clicks, the first one counts and the second one hears who was first.
 */
@Injectable()
export class RefundActions {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(PaymentsClient) private readonly payments: PaymentsClient,
  ) {}

  approve(brand: string, orderId: string, username: string): Promise<ActionResult> {
    return this.change(brand, orderId, username, 'refund_approved', {}, `
      update refunds set state = 'ready', approved_by = $3, approved_at = now(), next_at = now(), updated_at = now()
       where brand = $1 and order_id = $2 and state = 'awaiting_approval'`, [username]);
  }

  async reject(brand: string, orderId: string, username: string, reason: string): Promise<ActionResult> {
    if (!reason.trim()) return { ok: false, why: 'text_missing' };
    // Read the lease first. If anyone touches the refund while we ask the provider, the update below changes nothing.
    const now = await this.db.asStaff(brand, async (tx) => (await tx.query<CurrentRefund>(
      'select state, uncertain, lease_token from refunds where brand = $1 and order_id = $2', [brand, orderId])).rows[0]);
    if (!now) return { ok: false, why: 'not_found' };

    if (now.state === 'needs_review') {
      if (now.uncertain) return { ok: false, why: 'may_already_be_paid' };
      const seen = await this.payments.lookup(brand, orderId);
      if (seen === null) return { ok: false, why: 'provider_not_reachable' };
      if (seen.length > 0) return { ok: false, why: 'provider_shows_a_payment' };
    }
    return this.change(brand, orderId, username, 'refund_rejected', { reason }, `
      update refunds set state = 'rejected', closed_by = $3, reject_reason = $4, updated_at = now()
       where brand = $1 and order_id = $2 and lease_token = $5 and state = $6
         and (state = 'awaiting_approval' or (state = 'needs_review' and not uncertain))`,
    [username, reason, now.lease_token, now.state]);
  }

  /** The refund stays uncertain if it was, so the worker still checks the provider before it pays. */
  tryAgain(brand: string, orderId: string, username: string): Promise<ActionResult> {
    return this.change(brand, orderId, username, 'refund_retried', {}, `
      update refunds set state = 'ready', attempts = 0, next_at = now(), lease_token = lease_token + 1, updated_at = now(),
             approved_by = coalesce(approved_by, $3), approved_at = coalesce(approved_at, now())
       where brand = $1 and order_id = $2 and state = 'needs_review'`, [username]);
  }

  /** The person has checked that the money reached the customer, or sent it another way. The note says how. */
  async settleByHand(brand: string, orderId: string, username: string, note: string): Promise<ActionResult> {
    if (!note.trim()) return { ok: false, why: 'text_missing' };
    return this.change(brand, orderId, username, 'refund_settled_by_hand', { note }, `
      update refunds set state = 'confirmed', closed_by = $3, updated_at = now(), note = concat_ws('; ', note, $4::text),
             approved_by = coalesce(approved_by, $3), approved_at = coalesce(approved_at, now())
       where brand = $1 and order_id = $2 and state = 'needs_review'`, [username, note], tellCustomer);
  }

  /** Refunds that wait for a person, and refunds that should have been finished by now. */
  list(brand: string): Promise<RefundForStaff[]> {
    // Not measured from updated_at: every retry moves that, so a refund that keeps failing would never show up.
    return this.db.asStaff(brand, async (tx) => (await tx.query<RefundForStaff>(`
      select brand, order_id, phone, amount_bdt, language, state, reason, note, attempts, approved_by, created_at,
             uncertain or attempts > 0 or coalesce(note like '%' || $2 || '%', false) as may_already_be_paid
        from refunds
       where brand = $1
         and (state in ('awaiting_approval', 'needs_review')
              or (state in ('ready', 'sending', 'unknown')
                  and coalesce(approved_at, created_at) < now() - $3 * interval '1 minute'))
       order by created_at, order_id`, [brand, PROVIDER_ALREADY_SHOWS, STUCK_MINUTES])).rows);
  }

  /** Runs one conditional update, and saves the audit row (and the customer's news) in the same transaction. */
  private change(
    brand: string, orderId: string, username: string, action: string, inputs: Record<string, unknown>,
    update: string, values: unknown[], also?: (tx: PoolClient, refund: RefundFacts) => Promise<void>,
  ): Promise<ActionResult> {
    return this.db.asStaff(brand, async (tx) => {
      const { rows } = await tx.query<RefundFacts>(
        `${update} returning brand, order_id, phone, amount_bdt, language`, [brand, orderId, ...values]);
      const refund = rows[0];
      if (!refund) return this.whoWasFirst(tx, brand, orderId);
      await writeAudit(tx, {
        brand, phone: refund.phone, orderId, actorType: 'staff', actor: username, action,
        inputs: { amount_bdt: refund.amount_bdt, ...inputs },
      });
      await also?.(tx, refund);
      return { ok: true };
    });
  }

  private async whoWasFirst(tx: PoolClient, brand: string, orderId: string): Promise<ActionResult> {
    const refund = (await tx.query<CurrentRefund>(
      'select state from refunds where brand = $1 and order_id = $2', [brand, orderId])).rows[0];
    if (!refund) return { ok: false, why: 'not_found' };
    // Staff decisions, and a customer's change of mind. The worker's own steps are not decisions.
    const first = (await tx.query<EarlierDecision>(`
      select actor, action, at from audit
       where brand = $1 and order_id = $2 and ((actor_type = 'staff' and action like 'refund\\_%') or action = 'refund_paused')
       order by id desc limit 1`, [brand, orderId])).rows[0];
    return { ok: false, why: 'too_late', state: refund.state, first: first ?? null };
  }
}
