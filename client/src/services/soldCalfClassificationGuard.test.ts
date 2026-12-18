import { describe, it, expect } from 'vitest';
import { effectiveCalfStatus, matchesCalfSaleIdentity, isSoldCalfForList, uniqueCompletedCalfSale, unlinkedCompletedCalfSales } from './soldCalfClassificationGuard';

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

describe('sale-backed calf status', () => {
  const calf = { id: 9, calfNumber: 'TEMP-calving-a', calvingId: 'calving-a',
    birthday: '2026-07-21', managementStatus: '販売済み' };
  it('returns an unsold calf to the normal list without changing the saved record', () => {
    const sale = { calfId: '9', targetNumber: '5755', birthday: '2026-01-16',
      targetType: '子牛', status: '販売済み' };
    expect(isSoldCalfForList(calf, [sale])).toBe(false);
    expect(effectiveCalfStatus(calf, [sale]).managementStatus).toBe('育成中');
    expect(calf.managementStatus).toBe('販売済み');
    expect(effectiveCalfStatus(calf, null)).toBe(calf);
  });
  it('uses matching calf identity even with a stale local ID, not a matching ID alone', () => {
    const real = { ...calf, id: 2, calfNumber: '5755', calvingId: '', birthday: '2026-01-16' };
    const sale = { calfId: '9', targetNumber: '5755', birthday: '2026-01-16', targetType: '子牛', status: '取消' };
    expect(matchesCalfSaleIdentity(real, sale)).toBe(true);
    expect(matchesCalfSaleIdentity(calf, sale)).toBe(false);
    expect(effectiveCalfStatus(real, [sale]).managementStatus).toBe('育成中');
    expect(effectiveCalfStatus({...real, managementStatus:'育成中'}, [{...sale,status:'販売済み'}]).managementStatus).toBe('販売済み');
  });
  it('accepts an exact calving link and date for a genuinely sold untagged calf', () => {
    const sale = { calvingId: calf.calvingId, birthday: calf.birthday, targetNumber: '', targetType: '子牛', status: '販売済み' };
    expect(isSoldCalfForList(calf, [sale])).toBe(true);
    expect(isSoldCalfForList(calf, [{...sale,birthday:''}])).toBe(false);
  });
});
