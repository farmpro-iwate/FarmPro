import { describe, expect, it } from 'vitest';
import { explainTreatmentIdentity, unmatchedMedicationHintsForCattle } from './treatmentIdentityDiagnostics';

const cow = { id: 10, earTag: '5754', identificationNumber: '0000005754', name: 'ひめこ', birthday: '2022-05-01' };
const med = { recordType: '投薬', targetNumber: '5754', targetName: 'ひめこ', treatmentDate: '2026-12-15', medicine: 'ペニシリン' };
const ledger = { cattle: [cow], calves: [] };

describe('投薬記録の個体未照合理由（読み取り専用）', () => {
  it('一意一致は正常と表示し、入力を変更しない', () => {
    const before = structuredClone(med);
    expect(explainTreatmentIdentity(med, ledger)).toContain('一意に一致');
    expect(med).toEqual(before);
  });
  it('番号の未登録と不一致を区別する', () => {
    expect(explainTreatmentIdentity({ ...med, targetNumber: '' }, ledger)).toContain('照合用の耳標番号がありません');
    expect(explainTreatmentIdentity({ ...med, targetNumber: '9999' }, ledger)).toContain('見つかりません');
  });
  it('番号重複は自動リンクせずに理由を返す', () => {
    expect(explainTreatmentIdentity(med, { cattle: [cow, { ...cow, id: 11 }], calves: [] })).toContain('複数');
  });
  it('区分・個体識別番号・生年月日の矛盾を区別する', () => {
    expect(explainTreatmentIdentity({ ...med, targetType: '子牛' }, ledger)).toContain('対象区分');
    expect(explainTreatmentIdentity({ ...med, targetIdentificationNumber: '9999999999' }, ledger)).toContain('個体識別番号');
    expect(explainTreatmentIdentity({ ...med, targetBirthday: '2024-01-01' }, ledger)).toContain('生年月日');
  });
  it('古い個体参照IDを番号の一致だけで紐付けず、原因を明示する', () => {
    const record = { ...med, targetCattleId: 'old-device-cattle-id' };
    const unchanged = structuredClone(record);
    expect(explainTreatmentIdentity(record, ledger)).toContain('個体参照ID');
    expect(record).toEqual(unchanged);
  });
  it('番号以外の診断が正常な場合は古い参照IDと決めつけない', () => {
    expect(explainTreatmentIdentity({ ...med, targetCattleId: String(cow.id) }, ledger))
      .toContain('一意に一致');
  });
  it('仮番号や削除保留は安易に個体を特定しない', () => {
    expect(explainTreatmentIdentity({ ...med, targetNumber: '仮-1111' }, ledger)).toContain('仮番号');
    expect(explainTreatmentIdentity({ ...med, deletedAt: '2026-12-15' }, ledger)).toContain('削除済み');
  });
});

describe('個体カルテ内で移行元IDの欠落を診断', () => {
  const calf = { id: 33, calfNumber: '5754', name: 'ひめこ', birthday: '2022-05-01',
    identificationNumber: '0000005754' };
  it('同じ子牛と成牛があるが移行元IDが欠ける場合、理由を表示して原本を変更しない', () => {
    const before = structuredClone(med);
    const diagnosticLedger = { cattle: [cow], calves: [calf] };
    expect(unmatchedMedicationHintsForCattle(cow, [med], diagnosticLedger)).toEqual([
      expect.stringContaining('移行元の子牛IDが確認できません'),
    ]);
    expect(med).toEqual(before);
  });
  it('移行元IDが一致する場合は照合済みとして警告を出さない', () => {
    const linkedCow = { ...cow, sourceCalfId: 33 };
    expect(unmatchedMedicationHintsForCattle(linkedCow, [med], {
      cattle: [linkedCow], calves: [calf],
    })).toEqual([]);
  });
  it('異なる牛の薬品名や記録本文を勝手に診断表示しない', () => {
    const other = { ...med, targetNumber: '9999', targetName: '別の牛' };
    expect(unmatchedMedicationHintsForCattle(cow, [other], { cattle: [cow], calves: [calf] })).toEqual([]);
  });
  it('削除済み・削除保留の記録は警告に含めない', () => {
    expect(unmatchedMedicationHintsForCattle(cow, [
      { ...med, deletedAt: '2026-12-15' }, { ...med, treatmentSyncDeletePending: true },
    ], { cattle: [cow], calves: [calf] })).toEqual([]);
  });
});
