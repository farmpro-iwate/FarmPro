import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inspectRecoveryCandidate, simulateAnimalSnapshotFailure } from './animalSnapshotFailureRecoveryModel';

const old = { farmId: 'fixture-farm', generation: 35, commitId: 'commit-old', calfDigest: 'calf-old', cattleDigest: 'cow-old' };
const staged = [
  { kind: 'calves' as const, farmId: old.farmId, generation: 36, commitId: 'commit-new', digest: 'calf-new' },
  { kind: 'cattle' as const, farmId: old.farmId, generation: 36, commitId: 'commit-new', digest: 'cow-new' },
];
const next = { farmId: old.farmId, generation: 36, commitId: 'commit-new', calfDigest: 'calf-new', cattleDigest: 'cow-new' };

test('failures before manifest switch never expose only one ledger', () => {
  for (const point of ['before-staging', 'after-calves-staged', 'after-both-staged', 'before-manifest-switch'] as const) {
    const actual = simulateAnimalSnapshotFailure(old, old, staged, point);
    assert.deepEqual(actual.active, old);
    assert.equal(actual.status, 'old-generation-retained');
    assert.equal(actual.productionPublishAllowed, false);
  }
});

test('failure after simulated manifest switch keeps the new complete generation', () => {
  const result = simulateAnimalSnapshotFailure(old, old, staged, 'after-manifest-switch');
  assert.deepEqual(result.active, next);
  assert.equal(result.status, 'new-generation-visible');
  assert.equal(result.pending, null);
});

test('partial staging is rejected even if a failure happened before publish', () => {
  const result = simulateAnimalSnapshotFailure(old, old, staged.slice(0, 1), 'after-calves-staged');
  assert.equal(result.status, 'rejected');
  assert.deepEqual(result.active, old);
});

test('lost acknowledgment after commit must not roll back a committed generation', () => {
  const result = inspectRecoveryCandidate(old, next, staged);
  assert.deepEqual(result, { action: 'already-committed', reason: 'target-manifest-visible' });
});

test('concurrent different writer prevents retry overwriting published generation', () => {
  const otherWriter = { ...next, commitId: 'commit-other', calfDigest: 'calf-other' };
  const result = inspectRecoveryCandidate(old, otherWriter, staged);
  assert.equal(result.action, 'manual-review');
  assert.equal(result.reason, 'published-manifest-changed');
});

test('unchanged published generation permits a retry candidate but never writes', () => {
  const result = inspectRecoveryCandidate(old, old, staged);
  assert.equal(result.action, 'retry-candidate');
});
