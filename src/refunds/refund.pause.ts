import type { PoolClient } from 'pg';
import { writeAudit } from './refund.records.js';

/**
 * The customer changed their mind, so stop the refund and let a person look.
 * Run it as the customer. True means it was stopped before anything was sent.
 * False means it was too late, or there is no such refund: tell the customer and open a staff task.
 */
export async function pauseRefund(
  tx: PoolClient,
  who: { brand: string; phone: string; orderId: string; eventId: string },
): Promise<boolean> {
  // The higher lease_token stops a worker that holds this refund but has not sent it yet.
  // The old note stays, because it can say that money may have moved.
  const paused = await tx.query(`
    update refunds
       set state = 'needs_review', lease_token = lease_token + 1, next_at = now(), updated_at = now(),
           note = concat_ws('; ', note, 'the customer changed their mind')
     where brand = $1 and phone = $2 and order_id = $3 and state in ('awaiting_approval', 'ready') and not uncertain`,
  [who.brand, who.phone, who.orderId]);
  if (paused.rowCount !== 1) return false;
  await writeAudit(tx, {
    brand: who.brand, phone: who.phone, orderId: who.orderId, eventId: who.eventId,
    actorType: 'code', actor: 'change-of-mind', action: 'refund_paused',
  });
  return true;
}
