export const BRANDS = ['aurora', 'bytekart', 'greenleaf'] as const;

export interface Config {
  /** Digest of the image this app runs from, or 'local' outside Railway. */
  release: string;
  port: number;
  paymentsUrl: string;
  probeKey: string;
  /** One webhook key per brand. */
  brandKeys: Record<string, string>;
  db: { host: string; port: number; database: string };
  dbRoleSecret: string;
  /** False only on a developer's computer, where the page has no https. */
  staffCookieSecure: boolean;
  /** Without it the app runs in rules mode: it answers simple questions, and a person does the rest. */
  cloudflare: { account: string; token: string } | null;
  /** How many messages all copies together start to answer in a minute. The model allows 300 calls. */
  messagesPerMinute: number;
  /** How many copies of the app run. They share the limits of the model and of the payment provider. */
  copies: number;
}

export const CONFIG = Symbol('CONFIG');

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name]?.trim();
  if (!value) throw new Error(`Missing setting ${name}`);
  return value;
}

function readCount(env: NodeJS.ProcessEnv, name: string, other: number): number {
  const value = Number(env[name]?.trim() || other);
  if (!Number.isSafeInteger(value) || value < 1) throw new Error(`${name} must be a whole number above zero`);
  return value;
}

function readBrandKeys(env: NodeJS.ProcessEnv): Record<string, string> {
  const keys = Object.fromEntries(BRANDS.map((brand) => [brand, required(env, `BRAND_KEY_${brand.toUpperCase()}`)]));
  if (new Set(Object.values(keys)).size !== BRANDS.length) throw new Error('Two brands have the same BRAND_KEY');
  return keys;
}

function readSecureCookie(env: NodeJS.ProcessEnv): boolean {
  const value = env.STAFF_COOKIE_SECURE?.trim() || 'true';
  if (value !== 'true' && value !== 'false') throw new Error('STAFF_COOKIE_SECURE must be true or false');
  return value === 'true';
}

function readCloudflare(env: NodeJS.ProcessEnv): Config['cloudflare'] {
  const account = env.CLOUDFLARE_ACCOUNT_ID?.trim();
  const token = env.CLOUDFLARE_API_TOKEN?.trim();
  if (!account && !token) return null;
  // Half a key is a mistake. Without this, the app would quietly stay in rules mode.
  if (!account || !token) throw new Error('Set both CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN, or neither');
  return { account, token };
}

/** Reads every setting once at start, so a missing one stops the app instead of failing later. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    release: env.RELEASE_DIGEST?.trim() || 'local',
    port: Number(env.PORT ?? 3000),
    paymentsUrl: required(env, 'PAYMENTS_URL').replace(/\/+$/, ''),
    probeKey: required(env, 'PROBE_KEY'),
    brandKeys: readBrandKeys(env),
    db: { host: required(env, 'DB_HOST'), port: Number(env.DB_PORT ?? 5432), database: required(env, 'DB_NAME') },
    dbRoleSecret: required(env, 'DB_ROLE_SECRET'),
    staffCookieSecure: readSecureCookie(env),
    cloudflare: readCloudflare(env),
    messagesPerMinute: readCount(env, 'MESSAGES_PER_MINUTE', 240),
    copies: readCount(env, 'APP_COPIES', 1),
  };
}
