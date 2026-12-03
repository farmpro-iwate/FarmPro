import { describe, it, expect } from 'vitest';
import { isSoldCalfForList } from './soldCalfClassificationGuard';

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