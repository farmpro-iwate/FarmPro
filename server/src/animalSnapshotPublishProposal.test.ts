import assert from 'node:assert/strict';
import { test } from 'node:test';
import { proposeNextAnimalSnapshot } from './animalSnapshotPublishProposal';

const published = { farmId: 'fixture-farm', generation: 35, commitId: 'old-commit', calfDigest: 'old-calf-hash', cattleDigest: 'old-cow-hash' };
const next = [
  { kind: 'calves' as const, farmId: 'fixture-farm', generation: 36, commitId: 'new-commit', digest: 'new-calf-hash' },
  { kind: 'cattle' as const, farmId: 'fixture-farm', generation: 36, commitId: 'new-commit', digest: 'new-cow-hash' },
];

test('complete candidate pair proposes new generation without changing inputs', () => {
  const before = JSON.stringify({ published, next });
  const result = proposeNextAnimalSnapshot(published, { ...published }, next);
  assert.equal(result.status, 'ready');
  if (result.status === 'ready') {
    assert.equal(result.next.generation, 36);
    assert.equal(result.next.calfDigest, 'new-calf-hash');
    assert.equal(result.next.cattleDigest, 'new-cow-hash');
  }
  assert.equal(JSON.stringify({ published, next }), before);
});

test('partial staging and mixed generation cannot be published', () => {
  assert.deepEqual(proposeNextAnimalSnapshot(published, { ...published }, next.slice(0, 1)),
    { status: 'rejected', reason: 'incomplete-pair', publishAllowedInModel: false });
  const result = proposeNextAnimalSnapshot(published, { ...published }, [next[0], { ...next[1], generation: 37 }]);
  assert.equal(result.status, 'rejected');
});

test('concurrent edit with stale manifest is rejected', () => {
  const result = proposeNextAnimalSnapshot({ ...published, generation: 36 }, published, next);
  assert.equal(result.status, 'rejected');
  if (result.status === 'rejected') assert.equal(result.reason, 'stale-generation');
});

test('different farms, wrong commit or duplicate ledgers cannot be published', () => {
  for (const pair of [
    [next[0], { ...next[1], farmId: 'other-farm' }],
    [next[0], { ...next[1], commitId: 'other-commit' }],
    [next[0], { ...next[0] }],
  ]) {
    const result = proposeNextAnimalSnapshot(published, published, pair);
    assert.equal(result.status, 'rejected');
  }
});
