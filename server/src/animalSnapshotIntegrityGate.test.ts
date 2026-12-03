import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { verifySnapshotContent } from './animalSnapshotIntegrityGate';

const bytes = (text: string) => Buffer.from(text, 'utf8');
const digest = (value: Uint8Array) => createHash('sha256').update(value).digest('hex');
const calves = bytes('[{"id":"calf-test","calfNumber":"0067"}]');
const cattle = bytes('[{"id":"cow-test","earTag":"0011"}]');
const manifest = { farmId: 'fixture-farm', generation: 36, commitId: 'commit-fixture', calfDigest: digest(calves), cattleDigest: digest(cattle) };
const snapshot = { farmId: manifest.farmId, generation: 36, commitId: manifest.commitId, calves, cattle };

test('matching bytes are a verified candidate, never permission to publish', () => {
  const before = JSON.stringify(manifest);
  const result = verifySnapshotContent(manifest, snapshot);
  assert.deepEqual(result, { status: 'verified-candidate', verified: true, atomicSnapshotProven: false, migrationAllowed: false });
  assert.equal(JSON.stringify(manifest), before);
});

test('one changed byte in either ledger is rejected', () => {
  const alteredCalves = { ...snapshot, calves: bytes('[{"id":"calf-test","calfNumber":"0068"}]') };
  const alteredCattle = { ...snapshot, cattle: bytes('[{"id":"cow-test","earTag":"0012"}]') };
  for (const input of [alteredCalves, alteredCattle]) {
    const result = verifySnapshotContent(manifest, input);
    assert.equal(result.status, 'rejected');
    if (result.status === 'rejected') assert.equal(result.reason, 'digest-mismatch');
  }
});

test('farm, generation, and commit mismatch fail closed', () => {
  for (const input of [
    { ...snapshot, farmId: 'another-farm' },
    { ...snapshot, generation: 37 },
    { ...snapshot, commitId: 'other-commit' },
  ]) {
    const result = verifySnapshotContent(manifest, input);
    assert.equal(result.status, 'rejected');
    if (result.status === 'rejected') assert.equal(result.reason, 'metadata-mismatch');
  }
});

test('malformed expected digest is rejected before comparing content', () => {
  const result = verifySnapshotContent({ ...manifest, calfDigest: 'not-a-sha256' }, snapshot);
  assert.equal(result.status, 'rejected');
  if (result.status === 'rejected') assert.equal(result.reason, 'invalid-manifest');
});
