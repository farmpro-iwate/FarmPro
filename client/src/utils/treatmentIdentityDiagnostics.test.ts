import { describe, expect, it } from 'vitest';
import { explainTreatmentIdentity } from './treatmentIdentityDiagnostics';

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
