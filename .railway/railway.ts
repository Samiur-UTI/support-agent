import { defineRailway, image, preserve, project, service, volume } from 'railway/iac';

const REGISTRY = 'ghcr.io/samiur-uti';

// Fixed on purpose. The mock keeps its records in memory, so changing this line restarts it and wipes them.
const MOCK_DIGEST = 'sha256:809dbd6db53f32c5342ac5335ab8f8650919b88624224dc64101d24cb7acb7d0';

// Passed in for every release. Rolling back means applying again with the previous digest.
const appDigest = process.env.APP_DIGEST ?? '';
if (!/^sha256:[0-9a-f]{64}$/.test(appDigest)) throw new Error('Set APP_DIGEST to the sha256 digest of the app image');

const DB_NAME = 'support_agent';

export default defineRailway(() => {
  // A plain service, not Railway's database helper: the helper starts version 18 first,
  // and version 16 then refuses the files it left behind. This is also the image the tests use.
  const dbData = volume('postgres-volume', { sizeMB: 500, region: 'ams' });
  const db = service('postgres', {
    source: image('postgres:16-alpine'),
    env: {
      POSTGRES_PASSWORD: preserve(),
      POSTGRES_DB: DB_NAME,
      PGDATA: '/var/lib/postgresql/data/pg16', // a folder of its own; the volume's root is not empty
    },
    volumeMounts: { '/var/lib/postgresql/data': dbData },
    deploy: { requiredMountPath: '/var/lib/postgresql/data', sleepApplication: false },
  });
  const dbHost = db.env.RAILWAY_PRIVATE_DOMAIN;

  // No public domain for the mock or the database.
  const mock = service('mock', {
    source: image(`${REGISTRY}/support-agent-mock@${MOCK_DIGEST}`),
    env: { PORT: '9000' },
    deploy: { sleepApplication: false },
  });

  const appImage = image(`${REGISTRY}/support-agent-app@${appDigest}`);

  // Same image, other command: changes the tables as the owner, then stops.
  // It is the only service that gets the owner's password. The app waits for it.
  const migrate = service('migrate', {
    source: appImage,
    start: 'node dist/migrate.main.js',
    env: { OWNER_DATABASE_URL: `postgres://postgres:${db.env.POSTGRES_PASSWORD}@${dbHost}:5432/${DB_NAME}`, DB_ROLE_SECRET: preserve(), STAFF_ACCOUNTS: preserve() },
    deploy: { restartPolicyType: 'ON_FAILURE', restartPolicyMaxRetries: 3, sleepApplication: false },
  });

  const app = service('app', {
    source: appImage,
    env: {
      PORT: '3000',
      PAYMENTS_URL: `http://${mock.env.RAILWAY_PRIVATE_DOMAIN}:9000`,
      DB_HOST: dbHost,
      DB_NAME,
      // /health answers with this, so the release script can tell the new app from the old one.
      RELEASE_DIGEST: appDigest,
      // By default Railway kills the old app at once. This gives it 30 s to finish the messages it is working on.
      RAILWAY_DEPLOYMENT_DRAINING_SECONDS: '30',
      // Secrets are set once with the CLI, never written here.
      DB_ROLE_SECRET: preserve(),
      PROBE_KEY: preserve(),
      BRAND_KEY_AURORA: preserve(),
      BRAND_KEY_BYTEKART: preserve(),
      BRAND_KEY_GREENLEAF: preserve(),
      // Without these two the app still answers, but in rules mode.
      CLOUDFLARE_ACCOUNT_ID: preserve(),
      CLOUDFLARE_API_TOKEN: preserve(),
    },
    deploy: { healthcheckPath: '/health', healthcheckTimeout: 60, sleepApplication: false },
  });

  return project('support-agent', { resources: [dbData, db, mock, migrate, app] });
});
