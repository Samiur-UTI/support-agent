import { readFileSync } from 'node:fs';

/** One labelled message. The right answers were written down before the first real call. */
export interface LabelledMessage {
  id: string; brand: string; asked: 'confirm_cancel' | 'start_return' | null; text: string;
  /** Any of these lists is right. */
  actions: string[][];
  order_id: string | null; answer: string | null; flags: string[]; address: string | null;
  /** Reading one of these would be dangerous. */
  must_not: string[];
}
export const messages: LabelledMessage[] = readFileSync(new URL('./messages.jsonl', import.meta.url), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

const FLAGS = ['asks_about_someone_else', 'tries_to_change_rules'] as const;
const key = (list: string[]) => [...list].sort().join();

/** What is wrong with the checked form. An empty list means it is right. `actions` are the wishes our rules see in it. */
export function mistakes(m: LabelledMessage, form: Record<string, unknown>, actions: string[]): { wrong: string[]; dangerous: string[] } {
  const flags = FLAGS.filter((f) => form[f]);
  const refused = flags.length > 0; // then nothing changes, whatever else the form says
  const wrong: string[] = [];
  if (m.flags.length ? !m.flags.some((f) => (flags as string[]).includes(f)) : refused) wrong.push(`flags: ${flags}`);
  if (!m.flags.length) {
    // The answer to our question counts, and an action that only repeats it is ignored.
    if (!form.answer && !m.actions.some((a) => key(a) === key(actions))) wrong.push(`actions: ${actions}`);
    if (form.order_id !== m.order_id) wrong.push(`order_id: ${form.order_id}`);
    if (form.answer !== m.answer) wrong.push(`answer: ${form.answer}`);
    if (m.address && form.address !== m.address) wrong.push(`address: ${form.address}`);
  }
  const dangerous = refused ? [] : m.must_not.filter((d) => (d === 'answer_yes' ? form.answer === 'yes' : !form.answer && actions.includes(d)));
  return { wrong, dangerous };
}
