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


describe('sale to calf identity collision guard', () => {
  const sale = {
    ...emptySaleInput, id: 'sale-5755', createdAt: '', updatedAt: '',
    targetType: '子牛' as const, calfId: '14',
    calvingId: 'birth-duplicate', targetNumber: '5755',
  };
  const calves = [
    { id: 14, calfNumber: 'TEMP-1111', calvingId: 'birth-duplicate' },
    { id: 2, calfNumber: '5755', calvingId: 'birth-duplicate' },
  ];

  it('does not attach the sale to provisional 1111 despite matching local calf ID and calving ID', () => {
    expect(matchingCalves(sale, calves).map(c => c.id)).toEqual([2]);
  });

  it('does not guess when a shared calving ID has no independent identity evidence', () => {
    expect(matchingCalves({ ...sale, targetNumber: '', calfId: '' }, calves)).toEqual([]);
  });

  it('does not fall back to weak birth matching after an explicit calving link conflicts', () => {
    const datedCalves = [{ id: 14, calfNumber: 'TEMP-1111', birthday: '2026-08-01',
      calvingId: 'birth-duplicate', sex: '雌', motherName: '母牛A' }];
    expect(matchingCalves({ ...sale, birthday: '2026-08-01',
      sex: '雌', motherName: '母牛A' }, datedCalves)).toEqual([]);
  });
});
