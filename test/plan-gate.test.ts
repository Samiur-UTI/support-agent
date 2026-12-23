import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { digestBefore, hasRelease, planProblems, type Plan } from '../scripts/plan-gate.js';

// Real plans from "railway config plan --out" on 24 Dec 2026, made with a changed railway.ts and never applied.
const plans: Record<'firstRelease' | 'noChange' | 'otherMock' | 'noMock' | 'otherPort', Plan> =
  JSON.parse(readFileSync(new URL('fixtures/railway-plans.json', import.meta.url), 'utf8'));
const LIVE = 'sha256:7727e5a17a7865ffe3f18a60d18580540f393dce76f1e9472bf7a02448e42dc3';
const NEW = `sha256:${'a'.repeat(64)}`;

/** A copy of the first-release plan with one line changed. */
function edited(summary: string, change: object): Plan {
  const plan = structuredClone(plans.firstRelease);
  Object.assign(plan.changeSet.changes.find((c) => c.summary === summary)!, change);
  return plan;
}

test('allows a real release: two images, two variables and the Postgres line', () => {
  expect(plans.firstRelease.changeSet.changes).toHaveLength(5);
  expect(planProblems(plans.firstRelease, NEW)).toEqual([]);
  expect(hasRelease(plans.firstRelease)).toBe(true);
  expect(digestBefore(plans.firstRelease)).toBe(LIVE);
});

test('allows a later release, where the digest is updated and not set', () => {
  expect(planProblems(edited('Set variable app.RELEASE_DIGEST', { summary: 'Update variable app.RELEASE_DIGEST' }), NEW)).toEqual([]);
});

test('sees that there is nothing to release', () => {
  expect(planProblems(plans.noChange, LIVE)).toEqual([]);
  expect(hasRelease(plans.noChange)).toBe(false);
  expect(digestBefore(plans.noChange)).toBeNull();
});

test('blocks a new mock image, although Railway calls it safe', () => {
  expect(planProblems(plans.otherMock, LIVE)).toEqual(['not part of a release: Update mock source.image']);
});

test('blocks a deleted service', () => {
  expect(planProblems(plans.noMock, LIVE)).toEqual(['not part of a release: Delete service mock', 'Railway marks this plan as destructive']);
});

test('blocks any other setting', () => {
  expect(planProblems(plans.otherPort, LIVE)).toEqual(['not part of a release: Update variable app.PORT']);
});

test('blocks a plan for another digest', () => {
  expect(planProblems(plans.firstRelease, LIVE)).toHaveLength(3); // both images and the variable
});

test('blocks an allowed summary with other details, or one that is not marked safe', () => {
  const postgres = plans.noChange.changeSet.changes[0]!.summary;
  expect(planProblems(edited(postgres, { details: ['volumeAttachments.postgres-volume.mountPath (null → "/tmp")'] }), NEW)).toHaveLength(1);
  expect(planProblems(edited('Update app source.image', { details: [] }), NEW)).toHaveLength(1);
  expect(planProblems(edited('Update app source.image', { severity: 'destructive' }), NEW)).toHaveLength(1);
  expect(planProblems(edited('Set variable app.RAILWAY_DEPLOYMENT_DRAINING_SECONDS', { after: { value: '0' } }), NEW)).toHaveLength(1);
});
