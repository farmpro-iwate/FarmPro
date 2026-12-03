import { describe, expect, it } from 'vitest';
import { calfCloudIdentityHintsAnotherLocalRow, calfCloudUidIsAmbiguous, calfIdentityConflict, calfUidCollidesWithAnotherLocalRow, hasLegacyCalfIdentityHint } from './calfSyncIdentityGuard';

describe('Issue #947 conservative calf cloud identity evidence', () => {
  it('never approves conflicting identification numbers even when tags match', () => {
    const local = { calfNumber: '6967', identificationNumber: '0001' };
    const cloud = { calfNumber: '6967', identificationNumber: '0002' };
    expect(hasLegacyCalfIdentityHint(local, cloud)).toBe(true);
    expect(calfIdentityConflict(local, cloud)).toBe(true);
  });
  it('detects mismatched birth or calving information for same stable key', () => {
    expect(calfIdentityConflict(
      { calfNumber: '6967', birthday: '2026-01-01' },
      { calfNumber: '6967', birthday: '2026-02-01' },
    )).toBe(true);
    expect(calfIdentityConflict(
      { calvingId: 'birth-a' }, { calvingId: 'birth-b' },
    )).toBe(true);
  });
  it('does not equate provisional TEMP tags to formal numbers', () => {
    expect(hasLegacyCalfIdentityHint(
      { calfNumber: 'TEMP-1111' }, { calfNumber: '6967' },
    )).toBe(false);
    expect(calfIdentityConflict(
      { calfNumber: 'TEMP-1111' }, { calfNumber: '6967' },
    )).toBe(false);
  });
  it('treats same formal number as a hint, never a unique-ID proof', () => {
    expect(hasLegacyCalfIdentityHint(
      { calfNumber: '0067' }, { calfNumber: '0067' },
    )).toBe(true);
    expect(calfIdentityConflict(
      { calfNumber: '0067' }, { calfNumber: '0067' },
    )).toBe(false);
  });
  it('does not alter either record while inspecting identity', () => {
    const local = { calfNumber: '6967', identificationNumber: '0001' };
    const remote = { calfNumber: '1111', identificationNumber: '0001' };
    const before = JSON.stringify([local, remote]);
    expect(calfIdentityConflict(local, remote)).toBe(true);
    expect(JSON.stringify([local, remote])).toBe(before);
  });
  it('detects different immutable animal UIDs even when calf numbers match', () => {
    expect(calfIdentityConflict(
      { calfNumber: '6967', animalUid: '11111111-1111-4111-8111-111111111111' },
      { calfNumber: '6967', animalUid: '22222222-2222-4222-8222-222222222222' },
    )).toBe(true);
  });
  it('blocks a cloud UID from becoming a second local calf even under a different sync key', () => {
    const uid = '11111111-1111-4111-8111-111111111111';
    const rows = [{ id: 14, animalUid: uid, syncRecordId: 'manual-calf:source', calfNumber: '仮-1111' }];
    const before = JSON.stringify(rows);
    expect(calfUidCollidesWithAnotherLocalRow({ id: 'manual-calf:other', animalUid: uid }, rows)).toBe(true);
    expect(calfUidCollidesWithAnotherLocalRow({ id: 'manual-calf:source', animalUid: uid }, rows)).toBe(false);
    expect(calfUidCollidesWithAnotherLocalRow({ id: 'manual-calf:other' }, rows)).toBe(false);
    expect(JSON.stringify(rows)).toBe(before);
  });

  it('holds every cloud row if its UID is shared with an active or deleted record', () => {
    const uid = '11111111-1111-4111-8111-111111111111';
    const live = { id: 'calf:live', animalUid: uid };
    const deleted = { id: 'calf:deleted', animalUid: uid, deletedAt: '2026-12-03T00:00:00Z' };
    expect(calfCloudUidIsAmbiguous(live, [live, deleted])).toBe(true);
    expect(calfCloudUidIsAmbiguous(deleted, [live, deleted])).toBe(true);
    expect(calfCloudUidIsAmbiguous(live, [live])).toBe(false);
    expect(calfCloudUidIsAmbiguous({ id: 'calf:legacy' }, [live, deleted])).toBe(false);
  });

  it('holds a second cloud calf record with ear number 6892 under a new sync key', () => {
    const local = [{ id: 2, calfNumber: '6892', syncRecordId: 'calving:older-record' }];
    const remote = { id: 'calving:new-record', calfNumber: '6892' };
    const before = JSON.stringify(local);
    expect(calfCloudIdentityHintsAnotherLocalRow(remote, local)).toBe(true);
    expect(calfCloudIdentityHintsAnotherLocalRow({ ...remote, id: 'calving:older-record' }, local)).toBe(false);
    expect(calfCloudIdentityHintsAnotherLocalRow({ id: 'other', calfNumber: '6408' }, local)).toBe(false);
    expect(JSON.stringify(local)).toBe(before);
  });

  it('rejects a different sync key sharing full identification number even when ear tags differ', () => {
    const local = [{ id: 2, calfNumber: '5755', identificationNumber: '0000000001', syncRecordId: 'legacy' }];
    expect(calfCloudIdentityHintsAnotherLocalRow({
      id: 'new', calfNumber: '仮-1111', identificationNumber: '0000000001',
    }, local)).toBe(true);
  });

});
