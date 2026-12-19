import { describe, expect, it } from 'vitest';
import { createSale, emptySaleInput, matchingCalves } from './salesApi';

describe('sales status date validation', () => {
  it('販売済みで販売日がない場合は保存できない', async () => {
    await expect(createSale({
      ...emptySaleInput,
      targetName: 'テスト子牛',
      status: '販売済み',
      saleDate: '',
    })).rejects.toThrow('販売済みにする場合は、販売日を入力してください。');
  });

  it('出荷済みで出荷日がない場合は保存できない', async () => {
    await expect(createSale({
      ...emptySaleInput,
      targetName: 'テスト子牛',
      status: '出荷済み',
      shippingDate: '',
    })).rejects.toThrow('出荷済みにする場合は、出荷日を入力してください。');
  });
});


describe('Issue #947: sale and calf identity collision protection', () => {
  const sale = (fields: Record<string, unknown>) => ({
    ...emptySaleInput,
    id: 'sale-test', targetType: '子牛' as const, status: '販売済み' as const,
    targetNumber: '5755', targetName: '販売済み子牛', birthday: '2026-01-16',
    calvingId: 'calving-shared', calfId: '14',
    createdAt: '2026-12-10T00:00:00.000Z', updatedAt: '2026-12-10T00:00:00.000Z',
    ...fields,
  });

  it('rejects a different calf even when calvingId and local numeric calfId match', () => {
    const conflicting = [{ id: 14, calfNumber: 'TEMP-calving-shared',
      calvingId: 'calving-shared', name: '仮番号子牛', birthday: '2026-11-11' }];
    expect(matchingCalves(sale({}), conflicting)).toEqual([]);
  });

  it('rejects stale calvingId without a reliable matching calf rather than guessing by birth date', () => {
    const unrelated = [{ id: 99, calfNumber: 'different',
      birthday: '2026-01-16', sex: '雄', name: '販売済み子牛' }];
    expect(matchingCalves(sale({ sex: '雄' }), unrelated)).toEqual([]);
  });

  it('retains a consistent sale and calf match', () => {
    const correct = [{ id: 2, calfNumber: '5755', calvingId: 'calving-shared',
      name: '販売済み子牛', birthday: '2026-01-16' }];
    expect(matchingCalves(sale({}), correct)).toEqual(correct);
  });
});

it('does not fall back to sex or mother when a sale explicitly identifies another calf',()=>{
  const record={...emptySaleInput,id:'fixture',targetType:'子牛' as const,targetNumber:'0012',targetName:'別牛',
    birthday:'2026-01-01',sex:'雌',motherName:'母牛',calvingId:'',createdAt:'',updatedAt:''};
  const other={id:5,calfNumber:'0013',name:'別牛',birthday:'2026-01-01',sex:'雌',motherName:'母牛'};
  expect(matchingCalves(record,[other])).toEqual([]);
});
