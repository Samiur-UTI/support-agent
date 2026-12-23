import { type Entry, isReversalOf, type OrderRow, type Problem, type Report } from './clean.js';

/** Why a row is undecided, and what the agent does not do while it is. */
const REASONS: Record<Exclude<Problem, 'possible_double' | 'possible_reversal'>, { why: string; refuses: string }> = {
  blank_status: { why: 'The status is empty', refuses: 'Cancel, change the address, open a return or refund: every rule depends on the status' },
  bad_date: { why: 'The date is impossible or unreadable', refuses: 'Cancel, change the address, open a return or refund: it cannot count the days' },
  negative_total: { why: 'The total is below zero', refuses: 'Cancel, change the address, open a return or refund: the amount cannot be trusted' },
  changed_duplicate: { why: 'The same order ID appears twice with different content', refuses: 'Cancel, change the address, open a return or refund: it cannot tell which line is true' },
};

const BRAND_NAMES: Record<string, string> = { aurora: 'Aurora', bytekart: 'ByteKart', greenleaf: 'GreenLeaf' };
const nameOf = (o: OrderRow) => `${BRAND_NAMES[o.brand] ?? o.brand} ${o.order_id}`;
/** The report is public, so a phone keeps only its last three digits. */
const maskPhone = (phone: string) => `+880*******${phone.slice(-3)}`;
const taka = (n: number) => `BDT ${n.toLocaleString('en-US')}`;
const cell = (text: string) => text.replaceAll('|', '\\|');
const table = (head: string[], rows: string[][]) =>
  [head, head.map(() => '---'), ...rows].map((r) => `| ${r.map(cell).join(' | ')} |`).join('\n');

/** A positive order that matches a negative one in everything but the sign. */
const reversalOf = (order: OrderRow, all: Entry[]) => all.find((e) => isReversalOf(order, e.order))?.order;

function undecidedRow({ line, order }: Entry, all: Entry[]): string[] {
  const reasons = order.problems.filter((p) => p !== 'possible_double' && p !== 'possible_reversal');
  const why = reasons.map((p) => {
    if (p === 'bad_date') return `${REASONS[p].why}: ${order.raw.order_date}`;
    if (p !== 'negative_total') return REASONS[p].why;
    const match = reversalOf(order, all);
    return `${REASONS[p].why}: ${taka(order.total_bdt)}.${match ? ` It may be a reversal of ${nameOf(match)}` : ''}`;
  });
  return [String(line), nameOf(order), maskPhone(order.phone), why.join('. '), reasons.map((p) => REASONS[p].refuses).join('. ')];
}

/** The whole report as Markdown. Same input, same text: a test compares it with the committed file. */
export function renderReport({ entries, totals }: Report): string {
  const inGroup = (group: Entry['group']) => entries.filter((e) => e.group === group);
  const fixed = (fix: Entry['fixes'][number]) => {
    const all = entries.filter((e) => e.fixes.includes(fix));
    return [String(all.length), String(all.filter((e) => e.group === 'fixed').length)];
  };
  const reversals = entries.flatMap(({ order }) => {
    const match = order.total_bdt < 0 && reversalOf(order, entries);
    return match ? [`**${nameOf(order)} may be a reversal of ${nameOf(match)}.** Same customer, item, quantity and day, with ${taka(order.total_bdt)} against ${taka(match.total_bdt)}. It could also be a typing mistake. Please tell us which. Until then the agent changes neither: the money for ${nameOf(match)} may already have gone back.`] : [];
  });

  return `# Orders file: what we cleaned and what we could not decide

Written by \`npm run orders:report\` from the same code that imports the orders. Do not edit it by hand.
Line numbers count the header as line 1. Phone numbers show only their last three digits.

## Totals

${table(['Group', 'Rows', 'What it means'], [
    ['Clean', String(totals.clean), 'Stored as sent'],
    ['Fixed', String(totals.fixed), 'Only the format changed, never the meaning'],
    ['Rejected', String(totals.rejected), 'Not stored'],
    ['Undecided', String(totals.undecided), 'Needs a person. The agent changes nothing on these orders'],
    ['**All**', `**${entries.length}**`, ''],
  ])}

## What we fixed

One row can need both fixes. The last column leaves out rows that are rejected or undecided for another reason.

${table(['Fix', 'All rows', 'Rows in the Fixed group'], [
    ['Phone written as +8801XXXXXXXXX', ...fixed('phone')],
    ['Date written as YYYY-MM-DD, read day first', ...fixed('date')],
  ])}

## Rejected

${table(['Line', 'Order', 'Why'], inGroup('rejected').map((e) =>
    [String(e.line), nameOf(e.order), `Exact copy of line ${e.sameKeyAsLine}, which is kept`]))}

## Undecided

The agent still tells the customer what the file does say. For a change, it opens a task for a person.

${table(['Line', 'Order', 'Phone', 'Why', 'What the agent will refuse to do'], inGroup('undecided').map((e) => undecidedRow(e, entries)))}

${reversals.join('\n\n')}

## Possible double orders

Same brand, customer, item, quantity, total and day under two order IDs. Both are kept. The agent changes neither until a person has looked.

${table(['Line', 'Order', 'Phone', 'Item', 'Total', 'Date', 'Payment'], entries
    .filter((e) => e.group !== 'rejected' && e.order.problems.includes('possible_double'))
    .map(({ line, order: o }) => [String(line), nameOf(o), maskPhone(o.phone), `${o.qty} x ${o.item}`, taka(o.total_bdt), o.order_date ?? '', o.payment]))}

## What the file does not say

- **Delivery date.** Return windows count from delivery. If the order itself is recent enough, the window is certainly open. If not, a person decides.
- **Address.** The agent can save a new one, but cannot show the old one.
- **Sale or full price.** Aurora sale items have a shorter return window.
- **Refund history.** A cancelled prepaid order may already have been refunded, so a person checks first.
`;
}
