import type { Config } from '../../src/config.js';

/** Start the test database with: docker compose up -d --wait test-db */
export const OWNER_URL = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:local@127.0.0.1:5455/postgres';
export const ROLE_SECRET = 'test-role-secret';
export const TEMPLATE = 'support_agent_test_template';

export const urlFor = (database: string) => {
  const url = new URL(OWNER_URL);
  url.pathname = `/${database}`;
  return url.toString();
};

export function testConfig(over: Partial<Config> = {}, database = TEMPLATE): Config {
  const url = new URL(OWNER_URL);
  return {
    release: 'local',
    port: 0,
    paymentsUrl: 'http://127.0.0.1:1',
    probeKey: 'right',
    brandKeys: { aurora: 'key-a', bytekart: 'key-b', greenleaf: 'key-g' },
    db: { host: url.hostname, port: Number(url.port), database },
    dbRoleSecret: ROLE_SECRET,
    staffCookieSecure: true,
    cloudflare: null,
    messagesPerMinute: 100_000,
    copies: 1,
    ...over,
  };
}
