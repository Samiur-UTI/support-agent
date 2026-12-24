/**
 * Sent before anything has read the message, so it promises nothing.
 * Latin letters can be English or Banglish. We can't tell yet, so those customers get both.
 */
export function holdingReply(text: string): string {
  return /[\u0980-\u09FF]/.test(text)
    ? 'আপনার মেসেজ পেয়েছি। দেখে জানাচ্ছি, আবার পাঠানোর দরকার নেই।'
    : 'We have your message and are checking it. No need to send it again.\nApnar message peyechi. Dekhe janacchi, abar pathanor dorkar nei.';
}

/** Nothing was changed, and a person will answer. */
export function colleagueReply(text: string): string {
  return /[\u0980-\u09FF]/.test(text)
    ? 'আমাদের একজন সহকর্মী আপনার মেসেজটি দেখে উত্তর দেবেন।'
    : 'A colleague will read your message and reply.\nAmader ekjon sohokormi apnar message dekhe uttor deben.';
}
