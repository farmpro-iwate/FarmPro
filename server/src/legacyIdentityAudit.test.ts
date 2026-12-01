import assert from 'node:assert/strict';
import { test } from 'node:test';
import { auditLegacyAnimalReference, type LegacyAnimalReference, type VerifiedIdentityMapping } from './legacyIdentityAudit';

const farmId = 'farm-audit-fixture';
const reference = (sourceDeviceId: string, localRecordId: number): LegacyAnimalReference =>
  ({ farmId, sourceDeviceId, sourceStore: 'calves', localRecordId });

const mapping = (
  sourceDeviceId: string, localRecordId: number, animalUid: string,
  verified = true, reviewId = 'review-confirmed',
): VerifiedIdentityMapping => ({
  farmId, sourceDeviceId, sourceStore: 'calves', localRecordId, animalUid, verified, reviewId,
});

test('different calves with identical local ID on different devices stay independent', () => {
  const mappings = [
    mapping('device-a', 14, 'uid-temp-1111'),
    mapping('device-b', 14, 'uid-5755'),
  ];
  assert.deepEqual(auditLegacyAnimalReference(reference('device-a', 14), mappings),
    { status: 'resolved', animalUid: 'uid-temp-1111', via: 'VERIFIED_MAPPING' });
  assert.deepEqual(auditLegacyAnimalReference(reference('device-b', 14), mappings),
    { status: 'resolved', animalUid: 'uid-5755', via: 'VERIFIED_MAPPING' });
});

test('same calf with different local IDs resolves to one UID only after explicit review', () => {
  const mappings = [mapping('device-a', 2, 'uid-5755'), mapping('device-b', 14, 'uid-5755')];
  assert.equal(auditLegacyAnimalReference(reference('device-a', 2), mappings).status, 'resolved');
  assert.deepEqual(auditLegacyAnimalReference(reference('device-b', 14), mappings),
    { status: 'resolved', animalUid: 'uid-5755', via: 'VERIFIED_MAPPING' });
});

test('unreviewed calf, matching tag/birth, or calving ID stays unresolved', () => {
  const row = { ...reference('device-a', 14), earTag: '5755', birthday: '2026-01-16', calvingId: 'calving-1' };
  assert.deepEqual(auditLegacyAnimalReference(row, []),
    { status: 'unresolved', reason: 'UNVERIFIED_LEGACY_REFERENCE' });
  assert.deepEqual(auditLegacyAnimalReference(row, [mapping('device-a', 14, 'uid-5755', false)]),
    { status: 'unresolved', reason: 'UNVERIFIED_MAPPING' });
});

test('two reviewed mappings for one local row must not silently pick one', () => {
  const mappings = [
    mapping('device-a', 14, 'uid-temp-1111'),
    mapping('device-a', 14, 'uid-5755'),
  ];
  assert.deepEqual(auditLegacyAnimalReference(reference('device-a', 14), mappings),
    { status: 'conflict', reason: 'MULTIPLE_UIDS' });
});

test('canonical UID disagreeing with reviewed alias is a conflict', () => {
  const row = { ...reference('device-a', 14), animalUid: 'uid-temp-1111' };
  assert.deepEqual(auditLegacyAnimalReference(row, [mapping('device-a', 14, 'uid-5755')]),
    { status: 'conflict', reason: 'RECORD_MAPPING_DISAGREEMENT' });
});

test('unreviewed sidecar blocks even when record has an UID', () => {
  const row = { ...reference('device-a', 14), animalUid: 'uid-temp-1111' };
  assert.deepEqual(auditLegacyAnimalReference(row, [mapping('device-a', 14, 'uid-temp-1111', false)]),
    { status: 'unresolved', reason: 'UNVERIFIED_MAPPING' });
});

test('farm, device, and source store are all required to use local ID aliases', () => {
  const mappings = [mapping('device-a', 14, 'uid-5755')];
  assert.deepEqual(auditLegacyAnimalReference({ ...reference('device-a', 14), farmId: 'other-farm' }, mappings),
    { status: 'unresolved', reason: 'UNVERIFIED_LEGACY_REFERENCE' });
  assert.deepEqual(auditLegacyAnimalReference({ ...reference('device-a', 14), sourceStore: 'sales' }, mappings),
    { status: 'unresolved', reason: 'UNVERIFIED_LEGACY_REFERENCE' });
  assert.deepEqual(auditLegacyAnimalReference({ ...reference('device-a', 14), sourceDeviceId: '' }, mappings),
    { status: 'unresolved', reason: 'MISSING_CONTEXT' });
});

test('already migrated record is recognized without a legacy mapping', () => {
  assert.deepEqual(auditLegacyAnimalReference(
    { ...reference('device-a', 14), animalUid: 'uid-5755' }, [],
  ), { status: 'resolved', animalUid: 'uid-5755', via: 'RECORD_UID' });
});

test('no valid review provenance means no confirmed link', () => {
  const row = reference('device-a', 14);
  assert.deepEqual(auditLegacyAnimalReference(row, [mapping('device-a', 14, 'uid-5755', true, '')]),
    { status: 'unresolved', reason: 'UNVERIFIED_MAPPING' });
});
