import { describe, expect, it } from 'vitest';
import { resolveTreatmentAnimal } from '../components/TreatmentHistory';
import { resolvePromotedCalfTreatmentCattle } from './treatmentPromotedCalfLineage';

const cow = { id: 12, name: 'ひめこ', earTag: '5754', birthday: '2026-01-04', sourceCalfId: 33, identificationNumber: '1391057543' };
const calf = { id: 33, name: 'ひめこ', calfNumber: '5754', birthday: '2026-01-04', promotedCattleId: 12, identificationNumber: '1391057543' };
const medication = { id: 'med-5754', recordType: '投薬', targetNumber: '5754', targetName: 'ひめこ', medicine: 'ペニシリン', dosage: 7 };
const ledger = { cattle: [cow], calves: [calf] };

describe('移行した子牛と繁殖牛が同一個体であることを確認して投薬履歴を照合', () => {
  it('両方向の移行IDが一致する場合は牛台帳の個体として表示', () => {
    expect(resolvePromotedCalfTreatmentCattle(medication, ledger)).toBe(cow);
    expect(resolveTreatmentAnimal(medication, ledger)).toEqual({ kind: 'cattle', animal: cow });
  });
  it('移行関係が片方向だけなら勝手に結びつけない', () => {
    expect(resolveTreatmentAnimal(medication, { cattle: [cow], calves: [{ ...calf, promotedCattleId: undefined }] })).toBeNull();
    expect(resolveTreatmentAnimal(medication, { cattle: [{ ...cow, sourceCalfId: undefined }], calves: [calf] })).toBeNull();
  });
  it('同じ番号の第三の牛や子牛がいたら自動照合しない', () => {
    expect(resolveTreatmentAnimal(medication, { cattle: [cow, { ...cow, id: 99 }], calves: [calf] })).toBeNull();
    expect(resolveTreatmentAnimal(medication, { cattle: [cow], calves: [calf, { ...calf, id: 99 }] })).toBeNull();
  });
  it('生年月日や個体識別番号の不一致なら自動照合しない', () => {
    expect(resolveTreatmentAnimal(medication, { cattle: [cow], calves: [{ ...calf, birthday: '2026-02-04' }] })).toBeNull();
    expect(resolveTreatmentAnimal(medication, { cattle: [cow], calves: [{ ...calf, identificationNumber: '別番号' }] })).toBeNull();
  });
  it('別名号・明示された子牛対象・保存済みの別IDを無視しない', () => {
    for (const row of [
      { ...medication, targetName: '別の牛' },
      { ...medication, targetType: '子牛' },
      { ...medication, targetCattleId: 987 },
      { ...medication, targetCalfId: 33 },
      { ...medication, targetBirthday: '2026-02-04' },
    ]) {
      expect(resolvePromotedCalfTreatmentCattle(row, ledger)).toBeNull();
    }
  });
  it('欠損した台帳や削除処理中の記録は結びつけない', () => {
    expect(resolvePromotedCalfTreatmentCattle(medication, { ...ledger, unavailable: ['calf'] })).toBeNull();
    expect(resolvePromotedCalfTreatmentCattle({ ...medication, treatmentSyncDeletePending: true }, ledger)).toBeNull();
  });
});
