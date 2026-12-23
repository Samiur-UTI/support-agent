import { createHash } from 'node:crypto';
import { normalisePhone } from '../phone.js';

export interface CustomerMessage {
  eventId: string;
  brand: string;
  phone: string;
  seq: number;
  sentAt: Date;
  text: string;
}

const MAX_TEXT = 2_000;

/** Returns the clean message, or the list of what is wrong with it. The brand is checked before this, against the key. */
export function readEvent(body: Record<string, unknown>, brand: string): { message: CustomerMessage } | { problems: string[] } {
  const { event_id: eventId, from, seq, sent_at: sent, text } = body;
  const problems: string[] = [];

  if (typeof eventId !== 'string' || !/^[\x21-\x7e]{1,100}$/.test(eventId)) problems.push('event_id: 1 to 100 letters, digits or signs, no spaces');
  const phone = typeof from === 'string' ? normalisePhone(from) : null;
  if (!phone) problems.push('from: a Bangladeshi mobile number, such as +8801711000001');
  if (!Number.isSafeInteger(seq) || (seq as number) < 0) problems.push('seq: a whole number, 0 or more');
  const sentAt = typeof sent === 'string' ? readTime(sent) : null;
  if (!sentAt) problems.push('sent_at: a real date and time with a zone, such as 2026-12-21T10:00:00+06:00');
  // PostgreSQL cannot store the zero character.
  if (typeof text !== 'string' || !text.trim() || text.length > MAX_TEXT || text.includes('\0')) problems.push(`text: 1 to ${MAX_TEXT} characters`);

  if (problems.length) return { problems };
  return { message: { eventId: eventId as string, brand, phone: phone!, seq: seq as number, sentAt: sentAt!, text: text as string } };
}

function readTime(value: string): Date | null {
  const parts = /^(\d{4})-(\d\d)-(\d\d)T\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)$/.exec(value);
  if (!parts) return null;
  // JavaScript turns 31 February into 3 March without an error, so check the day ourselves.
  const [year, month, day] = parts.slice(1, 4).map(Number) as [number, number, number];
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const time = new Date(value);
  return day <= daysInMonth && !Number.isNaN(time.getTime()) ? time : null;
}

/** Same event ID and same hash: a repeat. Same event ID and another hash: a clash. */
export function contentHash(m: CustomerMessage): string {
  return createHash('sha256').update(JSON.stringify([m.phone, m.seq, m.text])).digest('hex');
}
