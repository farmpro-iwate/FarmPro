import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inspectSharedGeneration } from './animalAuditGenerationContract';

const manifest = { farmId: 'fixture-farm-a', generation: 35, commitId: 'fixture-commit-a', state: 'committed' as const };
const calves = { farmId: manifest.farmId, generation: 35, commitId: manifest.commitId, kind: 'calves' as const };
const cattle = { farmId: manifest.farmId, generation: 35, commitId: manifest.commitId, kind: 'cattle' as const };

test('matching shared generation is only a candidate, never atomic proof', () => {
  const result = inspectSharedGeneration(manifest, calves, cattle, { ...manifest });
  assert.equal(result.observation, 'consistent-candidate');
  assert.deepEqual(result.reasons, []);
  assert.equal(result.atomicSnapshotProven, false);
  assert.equal(result.migrationAllowed, false);
});

test('a calf generation mismatch blocks snapshot acceptance', () => {
  const result = inspectSharedGeneration(manifest, { ...calves, generation: 36 }, cattle, manifest);
  assert.equal(result.observation, 'inconsistent');
  assert(result.reasons.includes('generation-mismatch'));
});

test('incomplete commit and altered cattle commit ID are rejected', () => {
  const result = inspectSharedGeneration({ ...manifest, state: 'preparing' }, calves,
    { ...cattle, commitId: 'another-commit' }, manifest);
  assert(result.reasons.includes('not-committed'));
  assert(result.reasons.includes('commit-mismatch'));
});

test('farm mismatch, invalid revision, and incorrect ledger labels fail closed', () => {
  const result = inspectSharedGeneration(manifest,
    { ...calves, farmId: 'other-farm', generation: -1, kind: 'cattle' }, cattle, manifest);
  assert.equal(result.observation, 'inconsistent');
  for (const reason of ['farm-mismatch', 'generation-mismatch', 'ledger-kind-mismatch'])
    assert(result.reasons.includes(reason));
});
