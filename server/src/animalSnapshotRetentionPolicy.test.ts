import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classifyAnimalSnapshotRetention } from './animalSnapshotRetentionPolicy';

const context = {
  farmId: 'fixture-farm', publishedGeneration: 36, previousVerifiedGeneration: 35,
  devicesFullyAudited: true, referenceGraphFullyAudited: true, backupsVerified: true,
};
const make = (generation: number) => ({
  farmId: context.farmId, generation, commitId: 'fixture-commit-' + generation,
  validated: true, backupProtected: false, referencedByDevice: false,
  externalReferenceUnknown: false,
});

test('published and previous verified generations are retained', () => {
  const out = classifyAnimalSnapshotRetention([make(35), make(36)], context);
  assert.deepEqual(out.map(x => x.decision), ['retain', 'retain']);
  assert(out[0].reasons.includes('previous-verified-generation'));
  assert(out[1].reasons.includes('published-generation'));
  assert(out.every(x => x.deletionAuthorized === false));
});

test('backup, device reference and unknown external links require retention', () => {
  const rows = [
    { ...make(30), backupProtected: true },
    { ...make(31), referencedByDevice: true },
    { ...make(32), externalReferenceUnknown: true },
  ];
  const out = classifyAnimalSnapshotRetention(rows, context);
  assert(out.every(x => x.decision === 'retain' && !x.deletionAuthorized));
});

test('incomplete device or reference audit never authorizes deletion', () => {
  const out = classifyAnimalSnapshotRetention([make(20)], {
    ...context, devicesFullyAudited: false, referenceGraphFullyAudited: false, backupsVerified: false,
  });
  assert.equal(out[0].decision, 'retain');
  assert(out[0].reasons.includes('devices-not-fully-audited'));
});

test('even an otherwise eligible old generation requires manual review', () => {
  const out = classifyAnimalSnapshotRetention([make(20)], context);
  assert.equal(out[0].decision, 'manual-review');
  assert.equal(out[0].deletionAuthorized, false);
});

test('wrong farm or duplicate generations are rejected', () => {
  assert.throws(() => classifyAnimalSnapshotRetention([{ ...make(20), farmId: 'other-farm' }], context));
  assert.throws(() => classifyAnimalSnapshotRetention([make(20), make(20)], context));
});
