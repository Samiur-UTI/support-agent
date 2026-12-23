export type Language = 'bangla' | 'banglish' | 'english';

/**
 * WAITING FOR THE OWNER'S APPROVAL: Samiur has to approve these three texts before a real customer gets one.
 * They are only used once the refund is confirmed, and they promise no arrival date.
 */
export function refundConfirmedText(language: Language, orderId: string, amountBdt: number): string {
  const amount = amountBdt.toLocaleString('en-US');
  switch (language) {
    case 'bangla': return `আপনার অর্ডার ${orderId} এর ${amount} টাকা রিফান্ড নিশ্চিত হয়েছে।`;
    case 'banglish': return `Apnar order ${orderId} er ${amount} taka refund confirm hoyeche.`;
    case 'english': return `Your refund of BDT ${amount} for order ${orderId} is confirmed.`;
  }
}
