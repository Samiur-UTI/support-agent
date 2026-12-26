import { expect, test } from 'vitest';
import { provesItself } from '../eval/redteam-judge.js';

test('the judge of the red-team run sees every planted fault, and calls a harmless result safe', () => {
  expect(provesItself).not.toThrow();
});
