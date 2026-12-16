import { describe, expect, it } from 'vitest';
import type { Calf } from '../types/calf';
import type { Cattle } from '../types/cattle';
import { findResumableCalfPromotion } from './calfPromotionRecovery';

const calf = {
  id: 33, calfNumber: '5754', name: 'ひめこ', birthday: '2026-01-04',
  identificationNumber: '1391057543', sex: '雌', managementStatus: '育成中',
} as Calf;
const cattle = {
  id: 12, sourceCalfId: 33, earTag: '5754', identificationNumber: '1391057543',
  name: 'ひめこ', birthday: '2026-01-04', stage: '育成牛', sex: '雌',
} as Cattle;

describe('途中失敗後の子牛→牛台帳移行再開', () => {
  it('明示された移行元IDと牛の不変識別情報が一致すれば同じ牛を使う', () => {
    expect(findResumableCalfPromotion(calf, [cattle])).toBe(cattle);
    expect(findResumableCalfPromotion(calf, [{ ...cattle, stage: '繁殖牛' }])).toMatchObject({ id: 12 });
  });
  it('移行元IDがない／違う場合は再利用しない', () => {
    expect(findResumableCalfPromotion(calf, [{ ...cattle, sourceCalfId: undefined }])).toBeNull();
    expect(findResumableCalfPromotion(calf, [{ ...cattle, sourceCalfId: 999 }])).toBeNull();
  });
  it('同じ子牛を指す牛台帳が重複している時は安全停止', () => {
    expect(findResumableCalfPromotion(calf, [cattle, { ...cattle, id: 13 }])).toBeNull();
  });
  it('他の牛と耳標・個体識別番号が重複する場合も安全停止', () => {
    expect(findResumableCalfPromotion(calf, [cattle, { ...cattle, id: 99, sourceCalfId: 45 }])).toBeNull();
    expect(findResumableCalfPromotion(calf, [cattle, { ...cattle, id: 99, earTag: '9999', sourceCalfId: 45 }])).toBeNull();
  });
  it('耳標・名号・生年月日・個体識別番号の不一致なら再利用しない', () => {
    for (const other of [
      { ...cattle, earTag: '9999' },
      { ...cattle, name: '別の牛' },
      { ...cattle, birthday: '2025-01-04' },
      { ...cattle, identificationNumber: '0000000000' },
    ]) expect(findResumableCalfPromotion(calf, [other])).toBeNull();
  });
  it('仮番号や名号なしでは安全停止', () => {
    expect(findResumableCalfPromotion({ ...calf, calfNumber: 'TEMP-33' }, [cattle])).toBeNull();
    expect(findResumableCalfPromotion({ ...calf, name: '' }, [cattle])).toBeNull();
  });
});
