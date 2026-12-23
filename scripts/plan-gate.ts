// Decides whether a Railway plan is only a release of the app. No input or output here, so it is easy to test.

export const IMAGE = 'ghcr.io/samiur-uti/support-agent-app';

export interface Plan {
  destructive: boolean;
  changeSet: { changes: { summary: string; severity: string; details?: string[]; after?: unknown }[] };
}
type Change = Plan['changeSet']['changes'][number];

// Railway lists this in every plan, although the volume is already mounted there.
const POSTGRES_SUMMARY = 'Update postgres volumeAttachments.postgres-volume.mountPath, volumeAttachments.postgres-volume.volume';
const POSTGRES_DETAILS = [
  'volumeAttachments.postgres-volume.mountPath (null → "/var/lib/postgresql/data")',
  'volumeAttachments.postgres-volume.volume (null → "volume.postgres-volume")',
];

const valueAfter = (change: Change) => (change.after as { value?: unknown } | undefined)?.value;

/** The only changes a release may make, by their exact summary. Anything else needs a person. */
function isAllowed(change: Change, digest: string): boolean {
  const details = change.details ?? [];
  switch (change.summary) {
    case 'Update app source.image':
    case 'Update migrate source.image':
      return details.length === 1 && details[0]!.endsWith(` → "${IMAGE}@${digest}")`);
    case 'Set variable app.RELEASE_DIGEST': // the first release
    case 'Update variable app.RELEASE_DIGEST': // every later one
      return valueAfter(change) === digest;
    case 'Set variable app.RAILWAY_DEPLOYMENT_DRAINING_SECONDS': // the first release only
      return valueAfter(change) === '30';
    case POSTGRES_SUMMARY:
      return JSON.stringify(details) === JSON.stringify(POSTGRES_DETAILS);
    default:
      return false;
  }
}

/** Why this plan must not be applied. An empty list means it may. */
export function planProblems(plan: Plan, digest: string): string[] {
  const problems = plan.changeSet.changes
    .filter((change) => change.severity !== 'safe' || !isAllowed(change, digest))
    .map((change) => `not part of a release: ${change.summary}`);
  if (plan.destructive !== false) problems.push('Railway marks this plan as destructive');
  return problems;
}

/** False when the only line is the Postgres one, so there is nothing to release. */
export function hasRelease(plan: Plan): boolean {
  return plan.changeSet.changes.some((change) => change.summary !== POSTGRES_SUMMARY);
}

/** The digest the project was set to before this plan, or null if the image does not change. */
export function digestBefore(plan: Plan): string | null {
  const change = plan.changeSet.changes.find((c) => c.summary === 'Update app source.image');
  return change?.details?.[0]?.match(/@(sha256:[0-9a-f]{64})" → /)?.[1] ?? null;
}
