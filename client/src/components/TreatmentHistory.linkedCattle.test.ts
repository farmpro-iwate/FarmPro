import { describe, expect, it } from 'vitest';
import { resolveTreatmentAnimal } from './TreatmentHistory';

const cow = {
  id: 12, earTag: '5754', name: 'ひめこ', birthday: '2026-01-04',
  identificationNumber: '1391057543', sourceCalfId: 33,
};
const calf = {
  id: 33, calfNumber: '5754', name: 'ひめこ', birthday: '2026-01-04',
  identificationNumber: '1391057543',
};
const medication = {
  id: 'medicine-1', recordType: '投薬', targetNumber: '5754',
  targetName: 'ひめこ', treatmentDate: '2026-12-15', medicine: 'ペニシリン',
};
const ledger = { cattle: [cow], calves: [calf] };

describe('同一個体の子牛・繁殖牛履歴は保存せず表示だけ連結', () => {
  it('元子牛ID・名号・生年月日が一致すれば既存の繁殖牛の履歴に表示する', () => {
    const before = structuredClone(medication);
    expect(resolveTreatmentAnimal(medication, ledger)).toEqual({ kind: 'cattle', animal: cow });
    expect(medication).toEqual(before);
  });
  it('移行元IDがなければ名前と耳標の一致だけでは統合しない', () => {
    expect(resolveTreatmentAnimal(medication, { cattle: [{ ...cow, sourceCalfId: undefined }], calves: [calf] })).toBeNull();
  });
  it('生年月日・名前・個体識別番号が矛盾すれば統合しない', () => {
    for (const broken of [
      { ...calf, birthday: '2025-01-04' },
      { ...calf, name: '他の牛' },
      { ...calf, identificationNumber: '9999999999' },
    ]) {
      expect(resolveTreatmentAnimal(medication, { cattle: [cow], calves: [broken] })).toBeNull();
    }
  });
  it('番号に別の牛または別の子牛が加わったら統合しない', () => {
    expect(resolveTreatmentAnimal(medication, { cattle: [cow, { ...cow, id: 99 }], calves: [calf] })).toBeNull();
    expect(resolveTreatmentAnimal(medication, { cattle: [cow], calves: [calf, { ...calf, id: 44 }] })).toBeNull();
  });
  it('明示的な保存済み参照IDや個体識別番号の矛盾は橋渡しで上書きしない', () => {
    for (const constraint of [
      { targetCattleId: 999 },
      { targetCalfId: 33, targetCalfNumber: '9999' },
      { animalSyncId: 'old-animal' },
      { targetIdentificationNumber: '9999999999' },
      { targetBirthday: '2025-01-04' },
    ]) {
      expect(resolveTreatmentAnimal({ ...medication, ...constraint }, ledger)).toBeNull();
    }
  });
  it('子牛を明示対象とする保存済み投薬は繁殖牛へ勝手に付け替えない', () => {
    expect(resolveTreatmentAnimal({ ...medication, targetType: '子牛' }, ledger)).toEqual({ kind: 'calf', animal: calf });
  });
  it('両台帳の一方が取得不能、削除待ちの投薬なら未照合のままにする', () => {
    expect(resolveTreatmentAnimal(medication, { ...ledger, unavailable: ['calf'] as const })).toBeNull();
    expect(resolveTreatmentAnimal({ ...medication, treatmentSyncDeletePending: true }, ledger)).toBeNull();
  });
});

describe('12月5日の保存情報と同じ、移行元IDがない旧台帳の読み取り専用照合', () => {
  const legacyCow = {
    ...cow, id: 14, sourceCalfId: undefined, acquisitionMethod: 'retained',
    identificationNumber: '1391057543',
  };
  const legacyCalf = {
    ...calf, id: 1, identificationNumber: '1391057543',
  };
  it('公的個体識別番号・耳標・名号・誕生日が一意に一致する旧記録は表示だけつなぐ', () => {
    const original = structuredClone(medication);
    expect(resolveTreatmentAnimal(medication, {
      cattle: [legacyCow], calves: [legacyCalf],
    })).toEqual({ kind: 'cattle', animal: legacyCow });
    expect(medication).toEqual(original);
  });
  it('公的識別番号が不足・相違、取得区分が自家留保以外ならつながない', () => {
    for (const altered of [
      { ...legacyCow, identificationNumber: '' },
      { ...legacyCow, identificationNumber: '0000000000' },
      { ...legacyCow, acquisitionMethod: 'purchased-calf' },
    ]) {
      expect(resolveTreatmentAnimal(medication, {
        cattle: [altered], calves: [legacyCalf],
      })).toBeNull();
    }
  });
  it('移行元IDが明示的に別の子牛を指す場合は公的番号が一致してもつながない', () => {
    expect(resolveTreatmentAnimal(medication, {
      cattle: [{ ...legacyCow, sourceCalfId: 99 }], calves: [legacyCalf],
    })).toBeNull();
  });
  it('同じ公的識別番号を持つ別レコードや別の名号・生年月日ならつながない', () => {
    expect(resolveTreatmentAnimal(medication, {
      cattle: [legacyCow, { ...legacyCow, id: 15 }], calves: [legacyCalf],
    })).toBeNull();
    expect(resolveTreatmentAnimal(medication, {
      cattle: [legacyCow], calves: [{ ...legacyCalf, birthday: '2025-01-04' }],
    })).toBeNull();
    expect(resolveTreatmentAnimal(medication, {
      cattle: [legacyCow], calves: [{ ...legacyCalf, name: '別の牛' }],
    })).toBeNull();
  });
  it('公的番号が一致しても別の保存済み投薬対象IDを上書きしない', () => {
    expect(resolveTreatmentAnimal({ ...medication, targetCattleId: 999 }, {
      cattle: [legacyCow], calves: [legacyCalf],
    })).toBeNull();
  });
});
