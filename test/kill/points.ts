/** The five places where the app is killed. */
export type Point = 'A' | 'B' | 'C' | 'D' | 'E';

export const POINTS: Record<Point, string> = {
  A: 'Before the refund row is saved: the message is claimed, the transaction is not committed',
  B: 'After "sending" is saved, before the provider is called',
  C: 'During the 12 s stall: the provider has paid, the answer is not back',
  D: 'After the provider said yes, before "confirmed" is saved',
  E: 'Inside the confirm transaction: the state is changed, nothing is committed, the customer is not told',
};

/** What the app writes to the runner, one JSON line each. */
export type AppLine =
  | { event: 'ready'; port: number }
  | { event: 'at-kill-point'; point: Point; orderId: string; waitedMs?: number; refundId?: string; stateInside?: string };

/** What the database and the provider show right after the app died. */
export interface Seen {
  message: string;
  messageClaims: number;
  refund: string | null;
  confirmations: number;
  atProvider: { refund_id: string }[];
}

/** Proves that the app died at the intended point. Returns what does not fit, or null. */
export function whyNotAtPoint(point: Point, line: Extract<AppLine, { event: 'at-kill-point' }>, seen: Seen): string | null {
  const paid = seen.atProvider.length;
  const fits = {
    A: () => seen.message === 'received' && seen.messageClaims > 0 && seen.refund === null && paid === 0,
    B: () => seen.refund === 'sending' && paid === 0,
    C: () => seen.refund === 'sending' && paid === 1 && line.waitedMs! >= 1_000 && line.waitedMs! < 12_000,
    D: () => seen.refund === 'sending' && paid === 1 && line.refundId === seen.atProvider[0]!.refund_id,
    // A refund that is confirmed by a later lookup can still be "unknown" here.
    E: () => (seen.refund === 'sending' || seen.refund === 'unknown') && line.stateInside === 'confirmed' && paid === 1 && seen.confirmations === 0,
  }[point]();
  return fits ? null : `${line.orderId}: not killed at point ${point}: ${JSON.stringify({ line, seen })}`;
}
