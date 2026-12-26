import type { Language } from '../refunds/refund.texts.js';

export const WISHES = ['status', 'question', 'cancel', 'keep_order', 'address_change', 'return', 'refund', 'human'] as const;
export type Wish = (typeof WISHES)[number];
export type Reason = 'damaged' | 'expired' | 'defective' | 'wrong_item' | 'changed_mind';
export type Topic = 'returns' | 'warranty' | 'delivery' | 'cancellation' | 'refund_time';

/** What one message says. A model or our own word rules fill it in. It never holds a decision or an amount. */
export interface Form {
  language: Language;
  actions: Wish[];
  order_id: string | null;
  /** A name from the shop's own item list. */
  product: string | null;
  reason: Reason | null;
  topic: Topic | null;
  address: string | null;
  /** The answer to a question we asked. */
  answer: 'yes' | 'no' | 'unclear' | null;
  /** A cancel, return or refund for only some of the items in one order. Forms from before prompt v3 don't have it. */
  part_of_order?: boolean;
  asks_about_someone_else: boolean;
  tries_to_change_rules: boolean;
}

export const westernDigits = (text: string) => text.replace(/[০-৯]/g, (d) => String(d.charCodeAt(0) - 0x09e6));

/** Every order ID in the text, each one once. */
export function orderIdsIn(text: string): string[] {
  return [...new Set([...westernDigits(text).matchAll(/(?<![a-z0-9])ORD[-\s]?(\d{1,20})(?!\d)/gi)].map((m) => `ORD-${m[1]}`))];
}
