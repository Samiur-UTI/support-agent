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

  const app = service('app', {
    source: image(`${REGISTRY}/support-agent-app@${appDigest}`),
    env: {
      PORT: '3000',
      PAYMENTS_URL: `http://${mock.env.RAILWAY_PRIVATE_DOMAIN}:9000`,
      PROBE_KEY: preserve(), // set once with the CLI, never written here
    },
    deploy: { healthcheckPath: '/health', healthcheckTimeout: 60, sleepApplication: false },
  });

  return project('support-agent', { resources: [db, mock, app] });
});
