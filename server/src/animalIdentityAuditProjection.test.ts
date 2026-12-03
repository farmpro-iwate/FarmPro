import assert from 'node:assert/strict';
import { test } from 'node:test';
import { projectFarmAnimalIdentities } from './animalIdentityAuditProjection';

test('projection retains distinct rows, tombstones and leading zeros', () => {
  const calves = [
    { id: 'a', calfNumber: '0067', calvingId: 'birth-x', deletedAt: '2026-11-01T00:00:00.000Z' },
    { id: 'b', calfNumber: '0090', calvingId: 'birth-x' },
  ];
  const cattle = [{ id: 'cow-a', earTag: '0101', name: 'fixture', birthday: '2024-01-01' }];
  const before = JSON.stringify({ calves, cattle });
  const result = projectFarmAnimalIdentities(calves, cattle);
  assert.deepEqual(result.counts, { calves: 2, cattle: 1 });
  assert.equal(result.calves[0].calfNumber, '0067');
  assert.equal(result.calves[0].deletedAt, '2026-11-01T00:00:00.000Z');
  assert.equal(result.calves[1].calvingId, 'birth-x');
  assert.equal(result.atomicSnapshot, false);
  assert.equal('name' in result.cattle[0], false);
  assert.equal(JSON.stringify({ calves, cattle }), before);
});

test('projection omits non-identity fields and returns no extra keys', () => {
  const result = projectFarmAnimalIdentities(
    [{ id: 'calf-1', calfNumber: '0001', note: 'fixture-note', milkAmount: 3 }],
    [{ id: 'cow-1', earTag: '0011', name: 'fixture-name', birthday: '2024-01-01', acquisitionPrice: 2500 }],
  );
  assert.deepEqual(result.calves[0], { id: 'calf-1', calfNumber: '0001' });
  assert.deepEqual(result.cattle[0], { id: 'cow-1', earTag: '0011', birthday: '2024-01-01' });
});
