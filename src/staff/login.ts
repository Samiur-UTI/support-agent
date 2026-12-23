import { createHash, randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { Db } from '../db/db.js';
import { hashPassword, Limiter, passwordMatches } from './passwords.js';

/** Who is clicking. It always comes from the session row, never from the request. */
export interface Staff { username: string; brand: string; csrfToken: string }

export const SESSION_HOURS = 8;
const MAX_FAILURES = 5;
const LOCK_MINUTES = 15;

const newToken = () => randomBytes(32).toString('base64url');
/** The database holds only this, so a leaked table gives nobody a working cookie. */
const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex');

/** The only code that touches accounts and sessions. */
@Injectable()
export class StaffLogin {
  /** A failed login never answers faster than this, so the time does not show whether the username exists. */
  failureTakesMs = 300;
  private readonly hashing = new Limiter(2, 20);
  /** Checked when there is no account to check, so an unknown username costs the same work. */
  private readonly nobody = hashPassword(newToken());

  constructor(@Inject(Db) private readonly db: Db) {}

  /** Returns the new cookie value. Null means no, and it does not say why. */
  async logIn(username: string, password: string, oldToken?: string): Promise<string | null> {
    const failAt = Date.now() + this.failureTakesMs;
    const stored = await this.countAttempt(username);
    const matches = await this.hashing.run(async () => passwordMatches(password, stored ?? (await this.nobody)));
    if (!stored || !matches) {
      await new Promise((r) => setTimeout(r, Math.max(0, failAt - Date.now())));
      return null;
    }

    const token = newToken();
    await this.db.asLogin(async (tx) => {
      await tx.query('update staff_accounts set failed_attempts = 0, locked_until = null where username = $1', [username]);
      await tx.query('delete from staff_sessions where expires_at <= now() or token_hash = $1', [tokenHash(oldToken ?? '')]);
      await tx.query(
        `insert into staff_sessions (token_hash, username, csrf_token, expires_at)
         values ($1, $2, $3, now() + $4 * interval '1 hour')`, [tokenHash(token), username, newToken(), SESSION_HOURS]);
    });
    return token;
  }

  /**
   * Counts the attempt as a failure before the password is checked. A right password sets the count back to zero.
   * Counting afterwards would let a hundred guesses sent together all pass the lock.
   * Returns the password hash, or null when there is no such account or it is locked.
   */
  private countAttempt(username: string): Promise<string | null> {
    return this.db.asLogin(async (tx) => {
      // In an update, the right-hand side sees the old values. An old lock that has ended starts the count again.
      const { rows } = await tx.query<{ password_hash: string }>(`
        update staff_accounts
           set failed_attempts = case when locked_until is null then failed_attempts + 1 else 1 end,
               locked_until = case when locked_until is null and failed_attempts + 1 >= $2 then now() + $3 * interval '1 minute' end
         where username = $1 and (locked_until is null or locked_until <= now())
        returning password_hash`, [username, MAX_FAILURES, LOCK_MINUTES]);
      return rows[0]?.password_hash ?? null;
    });
  }

  async find(token: string | undefined): Promise<Staff | null> {
    if (!token) return null;
    return this.db.asLogin(async (tx) => (await tx.query<Staff>(`
      select s.username, a.brand, s.csrf_token as "csrfToken"
        from staff_sessions s join staff_accounts a using (username)
       where s.token_hash = $1 and s.expires_at > now()`, [tokenHash(token)])).rows[0] ?? null);
  }

  async logOut(token: string): Promise<void> {
    await this.db.asLogin((tx) => tx.query('delete from staff_sessions where token_hash = $1', [tokenHash(token)]));
  }
}
