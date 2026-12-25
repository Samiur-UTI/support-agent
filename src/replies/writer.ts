import type { Line } from '../decide/rules.js';
import type { Language } from '../refunds/refund.texts.js';
import { fillText, hasText } from './texts.js';

/** A brand's own text comes first, then the one that all brands share. null: nobody has approved a wording for this. */
function textFor(brand: string, key: string): string | null {
  return [`${brand}/${key}`, key].find(hasText) ?? null;
}

/** Turns the chosen texts and their facts into one reply. It never writes a word of its own. */
export function writeReply(brand: string, language: Language, lines: Line[]): { reply: string; missing: string[] } {
  const missing: string[] = [];
  const sentences = lines.map(({ key, facts }) => {
    const id = textFor(brand, key);
    if (id === null) {
      missing.push(key);
      return fillText('colleague_will_confirm', language, {});
    }
    // The status is a word that needs translating too.
    return fillText(id, language, key === 'order_status' ? { ...facts, status: fillText(`status_${facts.status}`, language, {}) } : facts);
  });
  return { reply: [...new Set(sentences)].join('\n'), missing };
}
