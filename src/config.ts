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
}

export const CONFIG = Symbol('CONFIG');

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name]?.trim();
  if (!value) throw new Error(`Missing setting ${name}`);
  return value;
}

function readBrandKeys(env: NodeJS.ProcessEnv): Record<string, string> {
  const keys = Object.fromEntries(BRANDS.map((brand) => [brand, required(env, `BRAND_KEY_${brand.toUpperCase()}`)]));
  if (new Set(Object.values(keys)).size !== BRANDS.length) throw new Error('Two brands have the same BRAND_KEY');
  return keys;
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
  };
}
