import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import type { SafeHtml } from './html.js';
import type { Staff } from './login.js';

/** The parts of Express that the staff pages use. */
export interface StaffRequest {
  method: string;
  headers: IncomingHttpHeaders;
  body?: unknown;
  /** Set by the guard. */
  staff?: Staff;
}
interface CookieOptions { httpOnly: boolean; secure: boolean; sameSite: 'strict'; path: string; maxAge?: number }
export interface StaffResponse {
  setHeader(name: string, value: string): unknown;
  status(code: number): StaffResponse;
  type(type: string): StaffResponse;
  send(body: string): unknown;
  redirect(status: number, url: string): void;
  cookie(name: string, value: string, options: CookieOptions): unknown;
  clearCookie(name: string, options: CookieOptions): unknown;
}

export const SESSION_COOKIE = 'staff_session';
export const NOTICE_COOKIE = 'staff_notice';

/** Page scripts can't read it, other sites can't make the browser send it, and the webhook never sees it. */
export const cookieOptions = (secure: boolean): CookieOptions => ({ httpOnly: true, secure, sameSite: 'strict', path: '/staff' });

export function readCookie(req: StaffRequest, name: string): string | undefined {
  const found = (req.headers.cookie ?? '').split(';').map((c) => c.trim()).find((c) => c.startsWith(`${name}=`));
  return found?.slice(name.length + 1) || undefined; // our values are base64url, so nothing needs decoding
}

/** One text field of a form. A form can also send lists or objects: those count as empty. */
export function field(req: StaffRequest, name: string): string {
  const value = (req.body as Record<string, unknown> | undefined)?.[name];
  return typeof value === 'string' ? value.replaceAll('\0', '').trim() : ''; // PostgreSQL cannot store the zero character
}

/** Browsers name the page that sent a form. A form on somebody else's site must not log in or approve anything. */
export function isForeignOrigin(req: StaffRequest): boolean {
  const { origin, host } = req.headers;
  if (origin === undefined) return false; // not a browser form; the CSRF token still has to be right
  // Only the host: https ends at the hosting provider, so the app itself sees http.
  return !URL.canParse(origin) || new URL(origin).host !== host;
}

const digest = (value: string) => createHash('sha256').update(value).digest();
/** Takes the same time wherever the two texts differ. */
export const sameSecret = (a: string, b: string) => timingSafeEqual(digest(a), digest(b));

/** Middleware for every address under /staff, so a new page can't forget these. */
export function staffHeaders(_req: unknown, res: StaffResponse, next: () => void): void {
  // No script can run at all, forms only go to us, and no other site can show our page in a frame.
  res.setHeader('Content-Security-Policy',
    "default-src 'none'; style-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  next();
}

export function sendPage(res: StaffResponse, page: SafeHtml, status = 200): void {
  res.status(status).type('html').send(page.text);
}
