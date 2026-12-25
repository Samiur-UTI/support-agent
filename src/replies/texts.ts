import type { Language } from '../refunds/refund.texts.js';
import saved from './texts.json' with { type: 'json' };

const TEXTS: Record<string, Record<Language, string>> = saved.texts;

export const hasText = (id: string): boolean => Object.hasOwn(TEXTS, id);

/** Puts the facts into a text. One pass only, so a fact that contains "{order}" itself stays as it is. */
export function fillText(id: string, language: Language, facts: Record<string, string | number>): string {
  const text = TEXTS[id]?.[language];
  if (!text) throw new Error(`There is no text ${id} in ${language}`);
  return text.replace(/\{(\w+)\}/g, (_, name: string) => {
    const fact = facts[name];
    if (fact === undefined) throw new Error(`The text ${id} needs the fact ${name}`);
    return typeof fact === 'number' ? fact.toLocaleString('en-US') : fact;
  });
}
