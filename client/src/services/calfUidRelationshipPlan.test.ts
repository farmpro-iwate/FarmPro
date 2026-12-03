import { describe, expect, it } from 'vitest';
import { planCalfUidRelationships } from './calfUidRelationshipPlan';

describe('read-only UID propagation proposal for linked calves', () => {
  const uid = '11111111-1111-4111-8111-111111111111';
  const calf = { id: 2, calfNumber: '5755', calvingId: 'birth-5755',
    syncRecordId: `manual-calf:${uid}` };

  it('approves only corroborated reciprocal calf, calving, and sale records', () => {
    const calves = [calf];
    const calvings = [{ id: 'birth-5755', calfId: '2' }];
    const sales = [{ id: 'sale-5755', targetType: '子牛',
      calfId: '2', calvingId: 'birth-5755', targetNumber: '5755' }];
    const before = JSON.stringify({ calves, calvings, sales });
    const result = planCalfUidRelationships(calves, calvings, sales);
    expect(result.calfUids.retain).toEqual([{ localId: 2, animalUid: uid }]);
    expect(result.calvings).toEqual([{ id: 'birth-5755', calfLocalId: 2, animalUid: uid }]);
    expect(result.sales).toEqual([{ id: 'sale-5755', calfLocalId: 2, animalUid: uid }]);
    expect(result.review).toEqual([]);
    expect(JSON.stringify({ calves, calvings, sales })).toBe(before);
  });

  it('does not link sale 5755 to provisional calf 1111 through a reused calving ID', () => {
    const calves = [
      calf,
      { id: 14, calfNumber: '仮-1111', calvingId: 'birth-5755', syncRecordId: 'calving:birth-5755' },
    ];
    const result = planCalfUidRelationships(calves,
      [{ id: 'birth-5755', calfId: '2' }],
      [{ id: 'sale-5755', targetType: '子牛', calfId: '14',
        calvingId: 'birth-5755', targetNumber: '5755' }]);
    expect(result.calvings).toEqual([]);
    expect(result.sales).toEqual([]);
    expect(result.review.map(x => x.type)).toEqual(['calving', 'sale']);
  });

  it('rejects a missing or contradictory reciprocal calving reference', () => {
    const result = planCalfUidRelationships([calf],
      [{ id: 'birth-5755', calfId: '14' }],
      [{ id: 'sale-5755', targetType: '子牛', calfId: '2',
        calvingId: 'birth-other', targetNumber: '5755' }]);
    expect(result.calvings).toEqual([]);
    expect(result.sales).toEqual([]);
    expect(result.review).toHaveLength(2);
  });

  it('rejects multiple sale rows or duplicated calf numbers even when a UUID exists', () => {
    const result = planCalfUidRelationships([calf],
      [{ id: 'birth-5755', calfId: '2' }],
      [{ id: 's1', targetType: '子牛', calfId: '2', targetNumber: '5755' },
       { id: 's2', targetType: '子牛', calfId: '2', targetNumber: '5755' }]);
    expect(result.sales).toEqual([]);
    expect(result.review.map(r => r.id)).toEqual(['s1', 's2']);
  });

  it('never automatically assigns UUID to legacy calving-only calf', () => {
    const result = planCalfUidRelationships(
      [{ id: 14, calfNumber: '仮-1111', calvingId: 'birth-1111', syncRecordId: 'calving:birth-1111' }],
      [{ id: 'birth-1111', calfId: '14' }], []);
    expect(result.calfUids.retain).toEqual([]);
    expect(result.calvings).toEqual([]);
    expect(result.review).toHaveLength(1);
  });
});
