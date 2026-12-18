import { describe, it, expect } from 'vitest';
import { isSoldCalfForList, uniqueCompletedCalfSale, unlinkedCompletedCalfSales, isConfirmedSoldCalf, isUnconfirmedSoldCalf, assertUnconfirmedSoldCorrection, assertUnconfirmedSoldDeletion, soldDeletionStores, type SoldDeletionStore } from './soldCalfClassificationGuard';

describe('safe calf-list sale classification, Issue #947', () => {
  it('keeps unsold 仮-1111 in resident view when a 5755 sale reuses its local numeric ID', () => {
    const calf = { id: 12, calfNumber: 'TEMP-calving_1794356714728_bx44a9',
      calvingId: 'calving_1794356714728_bx44a9', birthday: '2026-11-11' };
    const sale = [{ calfId: '12', targetNumber: '5755', targetType: '子牛',
      status: '販売済み', birthday: '2026-01-16' }];
    expect(isSoldCalfForList(calf, sale)).toBe(false);
  });
  it('rejects a sale with a different label even when it shares a legacy calving ID', () => {
    const calf = { id: 13, calfNumber: 'TEMP-calving_1794356714728_bx44a9',
      calvingId: 'calving_1794356714728_bx44a9', birthday: '2026-11-11' };
    const sale = [{ calfId: '2', calvingId: calf.calvingId,
      targetNumber: '5755', targetType: '子牛', status: '販売済み' }];
    expect(isSoldCalfForList(calf, sale)).toBe(false);
  });
  it('keeps an untagged calf resident when sale only has a recycled numeric calf ID', () => {
    const calf = { id: 8, calfNumber: 'TEMP-calving_1794356714728_bx44a9',
      birthday: '2026-11-11' };
    const sale = [{ calfId: '8', targetType: '子牛', status: '販売済み' }];
    expect(isSoldCalfForList(calf, sale)).toBe(false);
  });
  it('keeps 仮-1111 resident when a sold sale only shares calving ID', () => {
    const calf = { id: 13, calfNumber: 'TEMP-calving_1794356714728_bx44a9',
      calvingId: 'calving_1794356714728_bx44a9', birthday: '2026-11-11' };
    const sale = [{ calvingId: calf.calvingId, targetType: '子牛',
      status: '販売済み', calfId: '13' }];
    expect(isSoldCalfForList(calf, sale)).toBe(false);
  });

  it('does not count a sale with only a recycled local numeric ID against a tagged calf', () => {
    const calf = { id: 13, calfNumber: '5754', birthday: '2026-07-20' };
    expect(isSoldCalfForList(calf, [{
      calfId: '13', targetType: '子牛', status: '販売済み',
    }])).toBe(false);
  });

  it('does not break a confirmed sale of 5755 or 6408', () => {
    for (const tag of ['5755', '6408']) {
      expect(isSoldCalfForList({ id: 9, calfNumber: tag }, [{
        calfId: '9', targetNumber: tag, targetType: '子牛', status: '販売済み',
      }])).toBe(true);
    }
  });

  it('still shows a verified matching sale of the same temporary calf', () => {
    const calf = { id: 8, calfNumber: 'TEMP-calving_1794356714728_bx44a9',
      calvingId: 'calving_1794356714728_bx44a9' };
    expect(isSoldCalfForList(calf, [{
      calvingId: calf.calvingId, targetNumber: calf.calfNumber,
      targetType: '子牛', status: '販売済み',
    }])).toBe(true);
  });
  it('preserves a direct sold status and a normal matching formal ear tag', () => {
    expect(isSoldCalfForList({id: 8, calfNumber:'TEMP-1',managementStatus:'販売済み'}, null)).toBe(true);
    expect(isSoldCalfForList({id: 5, calfNumber:'5755'}, [{
      targetNumber:'5755',status:'販売済み',targetType:'子牛',
    }])).toBe(true);
  });
  it('does not treat cancelled or deleted sale as sold evidence', () => {
    expect(isSoldCalfForList({id: 8, calfNumber:'TEMP-1'}, [{
      targetNumber:'TEMP-1',status:'取消',targetType:'子牛',
    },{targetNumber:'TEMP-1',status:'販売済み',targetType:'子牛',deletedAt:'2026-11-20'}])).toBe(false);
  });
});
describe('sold history editing links', () => {
  const calf = { id: 2, calfNumber: '5755', birthday: '2026-01-16', managementStatus: '販売済み' };
  const sale = { id: 'sale1', calfId: '14', targetNumber: '5755', birthday: '2026-01-16', targetType: '子牛', status: '販売済み' };
  it('links the actual sale instead of a recycled numeric calf ID', () => {
    const other = { id: 14, calfNumber: 'TEMP-14', birthday: '2026-11-11' };
    expect(uniqueCompletedCalfSale(calf, [calf, other], [sale])).toBe(sale);
    expect(uniqueCompletedCalfSale(other, [calf, other], [sale])).toBeUndefined();
    expect(uniqueCompletedCalfSale(calf, [calf, { ...calf, id: 3 }], [sale])).toBeUndefined();
    expect(uniqueCompletedCalfSale(calf, [calf], [sale, { ...sale, id: 'sale2' }])).toBeUndefined();
  });
  it('shows sale-only records once, without adding a synthetic calf', () => {
    const historical = { ...sale, id: 'legacy', targetNumber: '6034', birthday: '' };
    expect(unlinkedCompletedCalfSales([calf], [sale, historical, { ...historical, status: '取消' },
      { ...historical, targetType: '成牛' }, { ...historical, deletedAt: '2026-12-01' }])).toEqual([historical]);
    expect(unlinkedCompletedCalfSales([calf], null)).toEqual([]);
  });
});

describe('unverified sales recovery and deletion', () => {
  const calf = { id: 13, calfNumber: '0000', birthday: '2026-03-01', name: 'テスト子牛001', managementStatus: '販売済み' };
  const sale = { calfId: '13', targetNumber: '0000', birthday: '2026-03-01', targetType: '子牛', status: '販売済み' };
  const empty = () => Object.fromEntries(soldDeletionStores.map(store => [store, [] as Record<string, unknown>[]])) as Record<SoldDeletionStore, Record<string, unknown>[]>;
  it('distinguishes a stored flag from confirmed sale and does not silently restore', () => {
    expect(isConfirmedSoldCalf(calf, [])).toBe(false);
    expect(isUnconfirmedSoldCalf(calf, [])).toBe(true);
    expect(isSoldCalfForList(calf, [])).toBe(true);
    expect(isConfirmedSoldCalf(calf, [sale])).toBe(true);
    expect(isUnconfirmedSoldCalf(calf, [sale])).toBe(false);
    expect(() => assertUnconfirmedSoldCorrection(calf, [])).not.toThrow();
    expect(() => assertUnconfirmedSoldCorrection(calf, [sale])).toThrow();
    expect(() => assertUnconfirmedSoldCorrection(calf, null)).toThrow();
  });
  it('blocks deletion of linked sales, pending shipments and activity or calving history', () => {
    for (const [store, row] of [
      ['sales', sale], ['sales', { ...sale, status: '出荷予定' }],
      ['activityRecords', { animalKind: 'calf', animalId: '13' }],
      ['expenses', { animalEarTag: '0000' }],
      ['calvings', { calfId: '13', actualCalvingDate: '2026-03-01' }],
    ] as const) {
      const related = empty(); related[store].push(row);
      expect(() => assertUnconfirmedSoldDeletion(calf, related)).toThrow();
    }
    expect(() => assertUnconfirmedSoldDeletion({ ...calf, calvingId: 'real-calving' }, empty())).toThrow();
  });
  it('allows deliberate deletion of an isolated test calf despite a demonstrably unrelated stale calving ID', () => {
    const related = empty();
    related.calvings.push({ calfId: '13', calfName: '6613', actualCalvingDate: '2026-04-23' });
    expect(() => assertUnconfirmedSoldDeletion(calf, related)).not.toThrow();
    // A live sale matching the same tag blocks regardless of a date disagreement.
    related.sales.push({ ...sale, birthday: '2026-04-01' });
    expect(() => assertUnconfirmedSoldDeletion(calf, related)).toThrow();
  });
});
