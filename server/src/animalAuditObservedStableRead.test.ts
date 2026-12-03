import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readObservedStableAnimalIdentities } from './animalAuditObservedStableRead';

test('stable fictional two-pass read reports data but does not claim atomicity', async () => {
  const calves = [{ id: 'calf-fixture', calfNumber: '0067' }];
  const cattle = [{ id: 'cow-fixture', earTag: '0022', name: 'fixture', birthday: '2024-01-01' }];
  let reads = 0;
  const result = await readObservedStableAnimalIdentities({
    readCalves: async () => { reads++; return calves; },
    readCattle: async () => { reads++; return cattle; },
  });
  assert.equal(reads, 4);
  assert.deepEqual(result.counts, { calves: 1, cattle: 1 });
  assert.equal(result.atomicSnapshot, false);
  assert.equal(result.calves[0].calfNumber, '0067');
});

test('changed calf between passes rejects the whole result', async () => {
  let pass = 0;
  await assert.rejects(readObservedStableAnimalIdentities({
    readCalves: async () => [{ id: 'calf-fixture', calfNumber: ++pass === 1 ? '6967' : '1111' }],
    readCattle: async () => [{ id: 'cow-fixture', earTag: '1234', name: 'fixture', birthday: '2024-01-01' }],
  }), /AUDIT_SNAPSHOT_CHANGED_DURING_READ/);
});

test('changed cattle between passes rejects the whole result', async () => {
  let pass = 0;
  await assert.rejects(readObservedStableAnimalIdentities({
    readCalves: async () => [{ id: 'calf-fixture', calfNumber: '6967' }],
    readCattle: async () => [{ id: 'cow-fixture', earTag: ++pass === 1 ? '1234' : '4321', name: 'fixture', birthday: '2024-01-01' }],
  }), /AUDIT_SNAPSHOT_CHANGED_DURING_READ/);
});
