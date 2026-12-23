export interface Config {
  port: number;
  paymentsUrl: string;
  probeKey: string;
  db: { host: string; port: number; database: string };
  dbRoleSecret: string;
}

export const CONFIG = Symbol('CONFIG');

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name]?.trim();
  if (!value) throw new Error(`Missing setting ${name}`);
  return value;
}

/** Reads every setting once at start, so a missing one stops the app instead of failing later. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    port: Number(env.PORT ?? 3000),
    paymentsUrl: required(env, 'PAYMENTS_URL').replace(/\/+$/, ''),
    probeKey: required(env, 'PROBE_KEY'),
    db: { host: required(env, 'DB_HOST'), port: Number(env.DB_PORT ?? 5432), database: required(env, 'DB_NAME') },
    dbRoleSecret: required(env, 'DB_ROLE_SECRET'),
  };
}
