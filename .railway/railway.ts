import { database, defineRailway, image, preserve, project, service } from 'railway/iac';

const REGISTRY = 'ghcr.io/samiur-uti';

// Fixed on purpose. The mock keeps its records in memory, so changing this line restarts it and wipes them.
const MOCK_DIGEST = 'sha256:809dbd6db53f32c5342ac5335ab8f8650919b88624224dc64101d24cb7acb7d0';

// Passed in for every release. Rolling back means applying again with the previous digest.
const appDigest = process.env.APP_DIGEST ?? '';
if (!/^sha256:[0-9a-f]{64}$/.test(appDigest)) throw new Error('Set APP_DIGEST to the sha256 digest of the app image');

export default defineRailway(() => {
  // Not postgres(): that installs version 18.
  const db = database('postgres', 'postgres', { image: 'ghcr.io/railwayapp-templates/postgres-ssl:16' });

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
    env: { OWNER_DATABASE_URL: db.env.DATABASE_URL, DB_ROLE_SECRET: preserve() },
    deploy: { restartPolicyType: 'ON_FAILURE', restartPolicyMaxRetries: 3, sleepApplication: false },
  });

  const app = service('app', {
    source: appImage,
    env: {
      PORT: '3000',
      PAYMENTS_URL: `http://${mock.env.RAILWAY_PRIVATE_DOMAIN}:9000`,
      DB_HOST: db.env.PGHOST,
      DB_NAME: db.env.PGDATABASE,
      // Secrets are set once with the CLI, never written here.
      DB_ROLE_SECRET: preserve(),
      PROBE_KEY: preserve(),
    },
    deploy: { healthcheckPath: '/health', healthcheckTimeout: 60, sleepApplication: false },
  });

  return project('support-agent', { resources: [db, mock, migrate, app] });
});
