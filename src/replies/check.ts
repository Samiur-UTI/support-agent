import type { Language } from '../refunds/refund.texts.js';
import type { TextBrief } from './catalogue.js';

export const LANGUAGES: Language[] = ['bangla', 'banglish', 'english'];

/** Words that say the money is back. Only the text for a confirmed refund may use them, and that one is not drafted here. */
const MONEY_IS_BACK = /\brefunded\b|\b(?:has|have) been (?:paid back|returned)|refund (?:hoyeche|hoye geche|kora hoyeche)|ফেরত (?:দেওয়া|দেয়া|পাঠানো) হয়েছে|রিফান্ড (?:করা )?(?:হয়েছে|হয়ে গেছে)/i;
/** Nobody can keep a promise like "soon". */
const PROMISE = /\bsoon\b|shortly|immediately|guarantee|shighroi|taratari|druto|শীঘ্রই|শিগগির|দ্রুত|তাড়াতাড়ি/i;

/** What a machine can find wrong with a text. A person still has to read it. */
export function problemsIn(brief: TextBrief, language: Language, body: unknown): string[] {
  if (typeof body !== 'string' || !body.trim()) return ['empty'];
  const text = body.normalize('NFC');
  const problems: string[] = [];
  const found = [...text.matchAll(/\{([^}]*)\}/g)].map((m) => m[1]!);
  if ([...found].sort().join() !== [...brief.facts].sort().join()) problems.push(`facts are ${found.join(', ') || 'none'}, must be ${brief.facts.join(', ') || 'none'}`);
  const words = text.replace(/\{[^}]*\}/g, '');
  if (/[{}]/.test(words)) problems.push('a loose bracket');
  if (/[0-9০-৯]/.test(words)) problems.push('a number in the text');
  if (language === 'bangla' ? /[a-z]/i.test(words) || !/[\u0980-\u09FF]/.test(words) : /[\u0980-\u09FF]/.test(words)) problems.push('wrong letters for this language');
  if (MONEY_IS_BACK.test(words)) problems.push('sounds as if the money is back');
  if (PROMISE.test(words)) problems.push('promises a time');
  if (text.length > 300) problems.push('too long');
  return problems;
}
