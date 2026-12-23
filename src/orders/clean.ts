import { BRANDS } from '../config.js';
import { normalisePhone } from '../phone.js';

const HEADER = ['order_id', 'tenant', 'phone', 'item', 'qty', 'total_bdt', 'order_date', 'status', 'payment'] as const;
type RawRow = Record<(typeof HEADER)[number], string>;

const STATUSES = ['placed', 'packed', 'shipped', 'delivered', 'cancelled'];
const PAYMENTS = ['bKash', 'card', 'COD'];

/** Why a person must look first. The first four make a row undecided; the last two are only warnings beside the group. */
export type Problem = 'blank_status' | 'bad_date' | 'negative_total' | 'changed_duplicate' | 'possible_double' | 'possible_reversal';
export type Fix = 'phone' | 'date';
export type Group = 'clean' | 'fixed' | 'rejected' | 'undecided';

/** One row of the orders table. */
export interface OrderRow {
  brand: string;
  order_id: string;
  phone: string;
  item: string;
  qty: number;
  total_bdt: number;
  order_date: string | null; // YYYY-MM-DD
  status: string | null;
  payment: string;
  problems: Problem[];
  raw: RawRow;
}

/** What happened to one line of the file. Every line gets exactly one entry. */
export interface Entry {
  line: number;
  group: Group;
  fixes: Fix[];
  order: OrderRow;
  /** Set when an earlier line has the same brand and order ID. */
  sameKeyAsLine?: number;
}

export interface Report {
  entries: Entry[];
  totals: Record<Group, number>;
}

/** A small strict CSV reader: commas, "quoted" fields with "" inside, and LF or CRLF line endings. */
export function readCsv(text: string): { line: number; fields: string[] }[] {
  const records: { line: number; fields: string[] }[] = [];
  let fields: string[] = [];
  let line = 1;
  let start = 1;
  let at = 0;
  while (at < text.length) {
    let value: string;
    if (text[at] === '"') {
      const quoted = /"((?:[^"]|"")*)"/y;
      quoted.lastIndex = at;
      const found = quoted.exec(text);
      if (!found) throw new Error(`Line ${start}: a quote is never closed`);
      value = found[1]!.replaceAll('""', '"');
      line += found[0].split('\n').length - 1;
      at = quoted.lastIndex;
    } else {
      const plain = /[^",\r\n]*/y;
      plain.lastIndex = at;
      value = plain.exec(text)![0];
      at = plain.lastIndex;
    }
    fields.push(value);

    // After a field only a comma, a line ending or the end of the file may follow.
    if (text[at] === ',') {
      at += 1;
      if (at < text.length) continue;
      fields.push(''); // the file ends right after a comma: one last empty field
    } else if (text.startsWith('\r\n', at)) at += 2;
    else if (text[at] === '\n') at += 1;
    else if (at < text.length) throw new Error(`Line ${start}: unexpected character after field ${fields.length}`);
    records.push({ line: start, fields });
    fields = [];
    line += 1;
    start = line;
  }
  return records;
}

/** Turns the three date formats into YYYY-MM-DD, day first. An impossible or unknown date is null, never a guess. */
export function readDate(raw: string): string | null {
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  let year = 0, month = 0, day = 0;
  let found: RegExpExecArray | null;
  if ((found = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw))) [year, month, day] = [+found[1]!, +found[2]!, +found[3]!];
  else if ((found = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(raw))) [day, month, year] = [+found[1]!, +found[2]!, +found[3]!];
  else if ((found = /^(\d{1,2}) ([A-Z][a-z]{2}) (\d{4})$/.exec(raw))) [day, month, year] = [+found[1]!, months.indexOf(found[2]!) + 1, +found[3]!];
  else return null;
  // JavaScript turns 31 November into 1 December, so check that the day and month survived.
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return date.toISOString().slice(0, 10);
}

/** Values the table cannot hold stop the import: better a failed release than a wrong order. */
function readRow(line: number, fields: string[]): { order: OrderRow; fixes: Fix[] } {
  // Name the line and the column only: this text reaches the logs.
  const stop = (column: string): never => { throw new Error(`Line ${line}: cannot read ${column}`); };
  if (fields.length !== HEADER.length) throw new Error(`Line ${line}: expected ${HEADER.length} fields, found ${fields.length}`);
  const raw = Object.fromEntries(HEADER.map((name, i) => [name, fields[i]])) as RawRow;

  if (!/^ORD-\d+$/.test(raw.order_id)) stop('order_id');
  if (!(BRANDS as readonly string[]).includes(raw.tenant)) stop('tenant');
  if (!raw.item) stop('item');
  if (!/^[1-9]\d*$/.test(raw.qty)) stop('qty');
  if (!/^-?\d+$/.test(raw.total_bdt)) stop('total_bdt');
  if (raw.status && !STATUSES.includes(raw.status)) stop('status');
  if (!PAYMENTS.includes(raw.payment)) stop('payment');
  const phone = normalisePhone(raw.phone) ?? stop('phone');
  const order_date = readDate(raw.order_date);
  const total_bdt = Number(raw.total_bdt);

  const problems: Problem[] = [];
  if (!raw.status) problems.push('blank_status');
  if (!order_date) problems.push('bad_date');
  if (total_bdt < 0) problems.push('negative_total');

  const fixes: Fix[] = [];
  if (phone !== raw.phone) fixes.push('phone');
  if (order_date && order_date !== raw.order_date) fixes.push('date');

  return {
    fixes,
    order: {
      brand: raw.tenant, order_id: raw.order_id, phone, item: raw.item, qty: Number(raw.qty), total_bdt,
      order_date, status: raw.status || null, payment: raw.payment, problems, raw,
    },
  };
}

const keyOf = (o: OrderRow) => `${o.brand}/${o.order_id}`;
/** Compared after cleaning. An impossible date keeps its raw text, so two different ones do not look equal. */
const contentOf = (o: OrderRow) =>
  JSON.stringify([o.phone, o.item, o.qty, o.total_bdt, o.order_date ?? o.raw.order_date, o.status, o.payment]);

/** Same customer, item, quantity, total and day under two order IDs. */
function markPossibleDoubles(rows: OrderRow[]): void {
  const alike = new Map<string, OrderRow[]>();
  for (const row of rows) {
    if (!row.order_date) continue; // two unknown dates are not the same date
    // The total is compared too: +13,600 and -13,600 look like a reversal, not a double.
    const key = JSON.stringify([row.brand, row.phone, row.item, row.qty, row.total_bdt, row.order_date]);
    alike.set(key, [...(alike.get(key) ?? []), row]);
  }
  for (const group of alike.values()) if (group.length > 1) for (const row of group) row.problems.push('possible_double');
}

/** A negative order with the same facts: the money for this one may already have gone back. */
export const isReversalOf = (negative: OrderRow, order: OrderRow) =>
  order.total_bdt > 0 && negative.total_bdt === -order.total_bdt && order.order_date !== null
  && negative.order_date === order.order_date && negative.brand === order.brand && negative.phone === order.phone
  && negative.item === order.item && negative.qty === order.qty;

/** Blocks the positive order too, so a refund for it can't pay the customer a second time. */
function markPossibleReversals(rows: OrderRow[]): void {
  for (const row of rows) if (rows.some((other) => isReversalOf(other, row))) row.problems.push('possible_reversal');
}

/** Raw file text in, rows for the table and the report out. Touches no file and no database. */
export function cleanOrders(text: string): { rows: OrderRow[]; report: Report } {
  const [header, ...records] = readCsv(text);
  if (header?.fields.join() !== HEADER.join()) throw new Error(`Wrong header: expected ${HEADER.join()}`);
  if (!records.length) throw new Error('The file has no orders');

  const kept = new Map<string, Entry>(); // the first line of each brand + order ID: these are stored
  const entries: Entry[] = [];
  for (const { line, fields } of records) {
    const entry: Entry = { line, group: 'clean', ...readRow(line, fields) };
    entries.push(entry);
    const first = kept.get(keyOf(entry.order));
    if (!first) {
      kept.set(keyOf(entry.order), entry);
      continue;
    }
    entry.sameKeyAsLine = first.line;
    if (contentOf(first.order) === contentOf(entry.order)) {
      entry.group = 'rejected';
      continue;
    }
    // We cannot know which version is true. The first is stored but blocked, the other is only in the report.
    for (const one of [first, entry]) {
      if (!one.order.problems.includes('changed_duplicate')) one.order.problems.push('changed_duplicate');
    }
  }

  for (const entry of entries) {
    if (entry.group === 'rejected') continue;
    if (entry.order.problems.length) entry.group = 'undecided';
    else if (entry.fixes.length) entry.group = 'fixed';
  }

  const rows = [...kept.values()].map((entry) => entry.order);
  // After grouping, because these two warnings do not change the group.
  markPossibleDoubles(rows);
  markPossibleReversals(rows);

  const totals: Record<Group, number> = { clean: 0, fixed: 0, rejected: 0, undecided: 0 };
  for (const entry of entries) totals[entry.group] += 1;
  return { rows, report: { entries, totals } };
}
