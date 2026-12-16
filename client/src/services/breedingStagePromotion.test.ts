import { describe, expect, it } from 'vitest';
import type { Breeding } from '../types/breeding';
import type { Cattle } from '../types/cattle';
import { findEligibleHeiferForPromotion } from './breedingStagePromotion';

const cow = { id: 12, name: 'ひめこ', earTag: '5754', sex: '雌', stage: '育成牛' } as Cattle;
const pregnancy = { cowEarTag: '5754', cowName: 'ひめこ', pregnancyResult: '受胎', pregnancyCheckDate: '2026-12-15' } as Breeding;
describe('受胎確認による同じ牛の育成牛→繁殖牛移行', () => {
  it('受胎と鑑定日があり台帳で一意なら既存牛だけを返す', () => {
    expect(findEligibleHeiferForPromotion(pregnancy, [cow])).toBe(cow);
  });
  it.each([
    { pregnancyResult: '未鑑定' },
    { pregnancyResult: '空胎' },
    { pregnancyResult: '' },
    { pregnancyCheckDate: '' },
    { cowEarTag: '' },
    { cowName: '' },
    { cowName: '別の牛' },
  ])('種付のみ・受胎未確認・識別不足では移行しない (%j)', change => {
    expect(findEligibleHeiferForPromotion({ ...pregnancy, ...change }, [cow])).toBeNull();
  });
  it('同じ耳標番号が牛台帳内で重複している場合は移行しない', () => {
    expect(findEligibleHeiferForPromotion(pregnancy, [cow, { ...cow, id: 21 }])).toBeNull();
  });
  it('既に繁殖牛なら移行しない', () => {
    expect(findEligibleHeiferForPromotion(pregnancy, [{ ...cow, stage: '繁殖牛' }])).toBeNull();
  });
  it('オスや削除済みの記録は移行しない', () => {
    expect(findEligibleHeiferForPromotion(pregnancy, [{ ...cow, sex: '雄' }])).toBeNull();
    expect(findEligibleHeiferForPromotion(pregnancy, [{ ...cow, deletedAt: '2026-12-15' } as Cattle])).toBeNull();
  });
});
