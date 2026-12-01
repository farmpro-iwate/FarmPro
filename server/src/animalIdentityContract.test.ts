import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareAnimalIdentity } from './animalIdentityContract';

const farm = 'farm-identity-test';

test('same local calfId for different canonical animals is never treated as the same calf', () => {
  const a = { farmId: farm, animalUid: 'calf-5755', localId: 14, earTag: '5755' };
  const b = { farmId: farm, animalUid: 'calf-temp-1111', localId: 14, earTag: 'TEMP-1111' };
  assert.deepEqual(compareAnimalIdentity(a, b), { status: 'different', reason: 'CANONICAL_UID_MISMATCH' });
});

test('different local calfIds for the same canonical animal resolve to the same calf', () => {
  const a = { farmId: farm, animalUid: 'calf-5755', localId: 2 };
  const b = { farmId: farm, animalUid: 'calf-5755', localId: 14 };
  assert.deepEqual(compareAnimalIdentity(a, b), { status: 'same', reason: 'CANONICAL_UID_MATCH' });
});

test('farm boundaries prevent linking equal animalUid across farms', () => {
  assert.deepEqual(compareAnimalIdentity(
    { farmId: 'farm-a', animalUid: 'uid-1', localId: 14 },
    { farmId: 'farm-b', animalUid: 'uid-1', localId: 14 },
  ), { status: 'different', reason: 'FARM_MISMATCH' });
});

test('legacy IDs and even matching ear tag/birthday cannot authorize identity without verification', () => {
  const original = { farmId: farm, localId: 14, earTag: '5755', birthday: '2026-01-16' };
  const copy = { farmId: farm, localId: 14, earTag: '5755', birthday: '2026-01-16' };
  assert.deepEqual(compareAnimalIdentity(original, copy), { status: 'unresolved', reason: 'UNVERIFIED_LEGACY_IDENTITY' });
});

test('canonical ID missing on either side prevents automatic link', () => {
  assert.deepEqual(compareAnimalIdentity(
    { farmId: farm, animalUid: 'calf-5755', localId: 2 },
    { farmId: farm, localId: 14, earTag: '5755' },
  ), { status: 'unresolved', reason: 'PARTIAL_CANONICAL_UID' });
});

test('missing farm context blocks identity resolution', () => {
  assert.deepEqual(compareAnimalIdentity(
    { animalUid: 'same', localId: 14 },
    { farmId: farm, animalUid: 'same', localId: 14 },
  ), { status: 'unresolved', reason: 'MISSING_FARM' });
});
