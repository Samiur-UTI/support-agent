import { Inject, Injectable } from '@nestjs/common';
import { CONFIG, type Config } from '../config.js';

export interface ProviderRefund {
  tenant: string;
  order_id: string;
  amount_bdt: number;
  refund_id: string;
}

/** `status: 0` means "no clear answer" (timeout, reset, unreadable body). It never means "failed". */
export interface PayAnswer {
  status: number;
  refund: ProviderRefund | null;
}

@Injectable()
export class PaymentsClient {
  /** The provider can pay and then answer 12 seconds late, so we wait longer than that. Tests make these shorter. */
  readonly timeouts = { lookupMs: 5_000, payMs: 20_000 };

  constructor(@Inject(CONFIG) private readonly config: Config) {}

  /** What the provider remembers about one order. `null` means we could not ask. */
  async lookup(tenant: string, orderId: string): Promise<ProviderRefund[] | null> {
    // The provider ignores a blank filter and would return every brand's refunds.
    if (!tenant.trim() || !orderId.trim()) throw new Error('lookup needs a brand and an order ID');
    const query = new URLSearchParams({ tenant, order_id: orderId });
    try {
      const res = await fetch(`${this.config.paymentsUrl}/refunds?${query}`, {
        signal: AbortSignal.timeout(this.timeouts.lookupMs),
      });
      if (res.status !== 200) return null;
      const body = (await res.json()) as { refunds?: unknown };
      if (!Array.isArray(body.refunds)) return null;
      return (body.refunds as ProviderRefund[]).filter((r) => r.tenant === tenant && r.order_id === orderId);
    } catch {
      return null;
    }
  }

  async pay(tenant: string, orderId: string, amountBdt: number, key: string): Promise<PayAnswer> {
    if (!tenant.trim() || !orderId.trim() || !key.trim()) throw new Error('pay needs a brand, an order ID and a key');
    // The provider accepts zero and negative amounts, so the check has to be here.
    if (!Number.isSafeInteger(amountBdt) || amountBdt <= 0) throw new Error('amount must be a positive whole number');
    try {
      const res = await fetch(`${this.config.paymentsUrl}/refund`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'idempotency-key': key },
        body: JSON.stringify({ tenant, order_id: orderId, amount_bdt: amountBdt }),
        signal: AbortSignal.timeout(this.timeouts.payMs),
      });
      const body = (await res.json()) as ProviderRefund;
      return { status: res.status, refund: res.status === 200 ? body : null };
    } catch {
      return { status: 0, refund: null };
    }
  }
}
