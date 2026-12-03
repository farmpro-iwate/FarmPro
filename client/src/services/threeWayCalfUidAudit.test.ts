import { describe, expect, it } from 'vitest';
import { buildLocalAnimalLinkSnapshot } from './localAnimalLinkSnapshot';
import { auditThreeWayCalfUids } from './threeWayCalfUidAudit';

const uid1 = '11111111-1111-4111-8111-111111111111';
const uid2 = '22222222-2222-4222-8222-222222222222';

describe('read-only PC phone cloud UID reconciliation', () => {
  it('confirms one consistent UID across three sources despite different local IDs', () => {
    const pc = buildLocalAnimalLinkSnapshot([
      { id: 3, animalUid: uid1, calfNumber: '6967', identificationNumber: '0000006967',
        calvingId: 'pc-birth', milkEndDate: '2026-11-28', managementStatus: '育成中' },
    ], []);
    const phone = buildLocalAnimalLinkSnapshot([
      { id: 41, animalUid: uid1, calfNumber: '6967', identificationNumber: '0000006967',
        calvingId: 'phone-birth', milkEndDate: '2026-11-28', managementStatus: '育成中' },
    ], []);
    const cloud = [{ id: 'manual-calf:uid1', animalUid: uid1, calfNumber: '6967',
      identificationNumber: '0000006967', milkEndDate: '2026-11-28', managementStatus: '育成中' }];
    const before = JSON.stringify({ pc, phone, cloud });
    expect(auditThreeWayCalfUids(pc, phone, cloud)).toEqual({
      counts: { pc: 1, phone: 1, cloud: 1 },
      confirmed: [uid1], needsReview: [],
      unverified: { pc: 0, phone: 0, cloud: 0 },
      containsLiveDataChanges: false,
    });
    expect(JSON.stringify({ pc, phone, cloud })).toBe(before);
  });

  it('flags the collision when one UID is assigned to different calf identification numbers', () => {
    const pc = buildLocalAnimalLinkSnapshot([
      { id: 14, animalUid: uid1, calfNumber: '仮-1111', identificationNumber: '1111' },
    ], []);
    const phone = buildLocalAnimalLinkSnapshot([
      { id: 2, animalUid: uid1, calfNumber: '5755', identificationNumber: '5755' },
    ], []);
    const cloud = [{ id: 'calving:legacy', animalUid: uid1, calfNumber: '5755',
      identificationNumber: '5755' }];
    const out = auditThreeWayCalfUids(pc, phone, cloud);
    expect(out.confirmed).toEqual([]);
    expect(out.needsReview).toEqual([{
      animalUid: uid1, reason: 'contradictory-identity', locations: ['pc', 'phone', 'cloud'],
    }]);
  });

  it('reports duplicate UID within one device without silently deduplicating headcount', () => {
    const pc = buildLocalAnimalLinkSnapshot([
      { id: 2, animalUid: uid1, calfNumber: '5755' },
      { id: 14, animalUid: uid1, calfNumber: '仮-1111' },
    ], []);
    const phone = buildLocalAnimalLinkSnapshot([{ id: 50, animalUid: uid1, calfNumber: '5755' }], []);
    const cloud = [{ id: 'uid', animalUid: uid1, calfNumber: '5755' }];
    const out = auditThreeWayCalfUids(pc, phone, cloud);
    expect(out.counts).toEqual({ pc: 2, phone: 1, cloud: 1 });
    expect(out.confirmed).toEqual([]);
    expect(out.needsReview[0]).toEqual({
      animalUid: uid1, reason: 'duplicate-uid', locations: ['pc', 'phone', 'cloud'],
    });
  });

  it('does not assume common identity when a UID is missing from one source', () => {
    const pc = buildLocalAnimalLinkSnapshot([{ id: 3, animalUid: uid1, calfNumber: '6967' }], []);
    const phone = buildLocalAnimalLinkSnapshot([{ id: 9, calfNumber: '6967' }], []);
    const cloud = [{ id: 'manual-calf:3', animalUid: uid1, calfNumber: '6967' }];
    const out = auditThreeWayCalfUids(pc, phone, cloud);
    expect(out.confirmed).toEqual([]);
    expect(out.unverified.phone).toBe(1);
    expect(out.needsReview).toEqual([{ animalUid: uid1,
      reason: 'missing-device', locations: ['pc', 'cloud'] }]);
  });

  it('counts invalid and absent UIDs as unverified and excludes cloud tombstones', () => {
    const pc = buildLocalAnimalLinkSnapshot([
      { id: 3, animalUid: '', calfNumber: '6967' },
      { id: 4, animalUid: 'calving:duplicate', calfNumber: '6613' },
    ], []);
    const phone = buildLocalAnimalLinkSnapshot([{ id: 5, animalUid: uid2 }], []);
    const cloud = [
      { id: 'deleted', animalUid: uid2, deletedAt: '2026-12-01' },
      { id: 'unverified', calfNumber: '6967' },
    ];
    const out = auditThreeWayCalfUids(pc, phone, cloud);
    expect(out.counts).toEqual({ pc: 2, phone: 1, cloud: 1 });
    expect(out.unverified).toEqual({ pc: 2, phone: 0, cloud: 1 });
    expect(out.confirmed).toEqual([]);
  });
  it('does not call 6967 synchronized when the PC and phone disagree on milk-end date', () => {
    const pc = buildLocalAnimalLinkSnapshot([
      { id: 3, animalUid: uid1, calfNumber: '6967', milkEndDate: '2026-11-28' },
    ], []);
    const phone = buildLocalAnimalLinkSnapshot([
      { id: 14, animalUid: uid1, calfNumber: '6967', milkEndDate: '' },
    ], []);
    const cloud = [{ id: 'manual-calf:uid', animalUid: uid1, calfNumber: '6967',
      milkEndDate: '2026-11-28' }];
    const out = auditThreeWayCalfUids(pc, phone, cloud);
    expect(out.confirmed).toEqual([]);
    expect(out.needsReview.map(item => item.reason)).toEqual(['feeding-state-difference']);
  });


  it('does not certify a UID while a separate legacy calf row shares its number', () => {
    const pc = buildLocalAnimalLinkSnapshot([
      { id: 2, animalUid: uid1, calfNumber: '5755', milkEndDate: '' },
      { id: 14, calfNumber: '5755', milkEndDate: '' },
    ], []);
    const phone = buildLocalAnimalLinkSnapshot([
      { id: 91, animalUid: uid1, calfNumber: '5755', milkEndDate: '' },
    ], []);
    const cloud = [{ id: 'manual-calf:uid1', animalUid: uid1, calfNumber: '5755', milkEndDate: '' }];
    const before = JSON.stringify({ pc, phone, cloud });
    const result = auditThreeWayCalfUids(pc, phone, cloud);
    expect(result.confirmed).toEqual([]);
    expect(result.needsReview.map(row => row.reason)).toEqual(['ambiguous-calf']);
    expect(result.counts.pc).toBe(2);
    expect(JSON.stringify({ pc, phone, cloud })).toBe(before);
  });


  it('does not confirm matching UID when cloud omits milk-end evidence', () => {
    const pc = buildLocalAnimalLinkSnapshot([
      { id: 1, animalUid: uid1, calfNumber: '6967', milkEndDate: '' },
    ], []);
    const phone = buildLocalAnimalLinkSnapshot([
      { id: 2, animalUid: uid1, calfNumber: '6967', milkEndDate: '' },
    ], []);
    const cloud = [{ id: 'cloud-1', animalUid: uid1, calfNumber: '6967' }];
    const result = auditThreeWayCalfUids(pc, phone, cloud);
    expect(result.confirmed).toEqual([]);
    expect(result.needsReview.map(row => row.reason)).toEqual(['feeding-state-difference']);
  });

  it('never confirms a live calf if a cloud tombstone has the same UID', () => {
    const pc = buildLocalAnimalLinkSnapshot([
      { id: 1, animalUid: uid1, calfNumber: '6892', milkEndDate: '' },
    ], []);
    const phone = buildLocalAnimalLinkSnapshot([
      { id: 2, animalUid: uid1, calfNumber: '6892', milkEndDate: '' },
    ], []);
    const cloud = [
      { id: 'cloud-live', animalUid: uid1, calfNumber: '6892', milkEndDate: '' },
      { id: 'cloud-deleted', animalUid: uid1, deletedAt: '2026-11-20' },
    ];
    const result = auditThreeWayCalfUids(pc, phone, cloud);
    expect(result.counts.cloud).toBe(1);
    expect(result.confirmed).toEqual([]);
    expect(result.needsReview.map(row => row.reason)).toEqual(['duplicate-uid']);
  });

  it('reports a tombstone-only UID as unresolved instead of omitting it', () => {
    const result = auditThreeWayCalfUids(
      buildLocalAnimalLinkSnapshot([], []),
      buildLocalAnimalLinkSnapshot([], []),
      [{ id: 'deleted-only', animalUid: uid1, deletedAt: '2026-11-20' }],
    );
    expect(result.confirmed).toEqual([]);
    expect(result.counts.cloud).toBe(0);
    expect(result.needsReview).toContainEqual({
      animalUid: uid1, reason: 'missing-device', locations: [],
    });
  });

  it('holds UID confirmation when another local calf shares the same birth link', () => {
    const pc = buildLocalAnimalLinkSnapshot([
      { id: 2, animalUid: uid1, calfNumber: '6892', calvingId: 'birth-duplicated', milkEndDate: '' },
      { id: 14, calfNumber: 'TEMP-legacy', calvingId: 'birth-duplicated', milkEndDate: '' },
    ], []);
    const phone = buildLocalAnimalLinkSnapshot([
      { id: 18, animalUid: uid1, calfNumber: '6892', calvingId: 'birth-other', milkEndDate: '' },
    ], []);
    const cloud = [{ id: 'sync-1', animalUid: uid1, calfNumber: '6892', milkEndDate: '' }];
    const result = auditThreeWayCalfUids(pc, phone, cloud);
    expect(result.confirmed).toEqual([]);
    expect(result.needsReview.map(row => row.reason)).toEqual(['ambiguous-calf']);
    expect(result.counts.pc).toBe(2);
  });

  it('holds identical UIDs when sale or management state disagrees', () => {
    const pc = buildLocalAnimalLinkSnapshot([{ id: 2, animalUid: uid1, calfNumber: '5755',
      milkEndDate: '', managementStatus: '販売済み' }], []);
    const phone = buildLocalAnimalLinkSnapshot([{ id: 4, animalUid: uid1, calfNumber: '5755',
      milkEndDate: '', managementStatus: '育成中' }], []);
    const cloud = [{ id: 'manual-calf:uid', animalUid: uid1, calfNumber: '5755',
      milkEndDate: '', managementStatus: '販売済み' }];
    const out = auditThreeWayCalfUids(pc, phone, cloud);
    expect(out.confirmed).toEqual([]);
    expect(out.needsReview.map(r => r.reason)).toEqual(['management-status-difference']);
  });

  it('holds legacy status omissions rather than assuming unsold', () => {
    const pc = buildLocalAnimalLinkSnapshot([{ id: 2, animalUid: uid1, calfNumber: '5755',
      milkEndDate: '', managementStatus: '販売済み' }], []);
    const phone = buildLocalAnimalLinkSnapshot([{ id: 4, animalUid: uid1, calfNumber: '5755',
      milkEndDate: '', managementStatus: '販売済み' }], []);
    const cloud = [{ id: 'manual-calf:uid', animalUid: uid1, calfNumber: '5755', milkEndDate: '' }];
    const out = auditThreeWayCalfUids(pc, phone, cloud);
    expect(out.confirmed).toEqual([]);
    expect(out.needsReview.map(r => r.reason)).toEqual(['management-status-difference']);
  });

});
