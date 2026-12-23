import { argon2, randomBytes, timingSafeEqual } from 'node:crypto';

/** OWASP's smallest advised setting for argon2id: 19 MiB of memory, 2 passes, 1 lane. */
const COST = { memory: 19_456, passes: 2, parallelism: 1 };
const HASH_BYTES = 32;

function derive(password: string, salt: Buffer, cost: typeof COST, length: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    argon2('argon2id', { message: password, nonce: salt, tagLength: length, ...cost }, (e, key) => (e ? reject(e) : resolve(key)));
  });
}

const base64 = (bytes: Buffer) => bytes.toString('base64').replace(/=+$/, '');

/** The result says how it was made, so the cost can go up later and old passwords still work. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await derive(password, salt, COST, HASH_BYTES);
  return `$argon2id$v=19$m=${COST.memory},t=${COST.passes},p=${COST.parallelism}$${base64(salt)}$${base64(hash)}`;
}

export async function passwordMatches(password: string, stored: string): Promise<boolean> {
  const parts = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([A-Za-z0-9+/]{22,})\$([A-Za-z0-9+/]{22,})$/.exec(stored);
  if (!parts) return false;
  const [memory, passes, parallelism] = parts.slice(1, 4).map(Number) as [number, number, number];
  const expected = Buffer.from(parts[5]!, 'base64');
  const given = await derive(password, Buffer.from(parts[4]!, 'base64'), { memory, passes, parallelism }, expected.length);
  return timingSafeEqual(given, expected);
}

export class TooBusy extends Error {}

/**
 * Each hash needs 19 MiB and a CPU thread. So only a few run at once, a short line may wait, and the rest are sent away.
 * Without this, a flood of logins could stop the whole app, refunds included.
 */
export class Limiter {
  private running = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(private readonly atOnce: number, private readonly longestLine: number) {}

  async run<T>(work: () => Promise<T>): Promise<T> {
    if (this.running < this.atOnce) this.running += 1;
    else if (this.waiting.length >= this.longestLine) throw new TooBusy('Too many logins at once');
    else await new Promise<void>((myTurn) => this.waiting.push(myTurn)); // the one before hands over its place
    try {
      return await work();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.running -= 1;
    }
  }
}
