import { fillText } from '../replies/texts.js';

export type Language = 'bangla' | 'banglish' | 'english';

/** Only used once the refund is confirmed. It promises no arrival date. */
export const refundConfirmedText = (language: Language, orderId: string, amountBdt: number): string =>
  fillText('refund_confirmed', language, { order: orderId, amount: amountBdt });
