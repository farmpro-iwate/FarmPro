import { describe, expect, it } from 'vitest';
import { verifyTreatmentCattleAtSave } from './treatmentCattleIdentity';
import { resolveTreatmentAnimal } from '../components/TreatmentHistory';

const sakura = {
  id: 77, earTag: '5754', identificationNumber: '0000005754',
  name: 'ひめこ', birthday: '2023-05-07',
};
const separate = { id: 78, earTag: '9999', name: '別の牛', birthday: '2024-01-01' };

describe('treatment cattle identity before save', () => {
  it('preserves portable identity for cattle card and resolves future history to the same cow', () => {
    const before = structuredClone([sakura, separate]);
    const verified = verifyTreatmentCattleAtSave('77', '5754', 'ひめこ', [sakura, separate], []);
    expect(verified).toEqual({
      targetType: '成牛', targetBirthday: '2023-05-07',
      targetIdentificationNumber: '0000005754',
    });
    expect(resolveTreatmentAnimal({
      targetNumber: '5754', targetName: 'ひめこ',
      recordType: '投薬', ...verified,
    }, { cattle: [sakura, separate], calves: [] })).toEqual({ kind: 'cattle', animal: sakura });
    expect([sakura, separate]).toEqual(before);
  });

  it('blocks wrong card, duplicate tags, changed names and calf collisions before write', () => {
    expect(() => verifyTreatmentCattleAtSave('78', '5754', 'ひめこ', [sakura, separate], [])).toThrow();
    expect(() => verifyTreatmentCattleAtSave('77', '5754', '別名', [sakura, separate], [])).toThrow();
    expect(() => verifyTreatmentCattleAtSave('77', '5754', 'ひめこ', [sakura, { ...separate, earTag: '5754' }], [])).toThrow();
    expect(() => verifyTreatmentCattleAtSave('77', '5754', 'ひめこ', [sakura], [{ calfNumber: '5754' }])).toThrow();
    expect(() => verifyTreatmentCattleAtSave('77', '5754', 'ひめこ', [{ ...sakura, deletedAt: '2026-12-15' }], [])).toThrow();
  });

  it('allows only a unique verified manual selection and keeps missing official ID optional', () => {
    expect(verifyTreatmentCattleAtSave(undefined, '5754', 'ひめこ',
      [{ ...sakura, identificationNumber: '' }], [])).toEqual({
      targetType: '成牛', targetBirthday: '2023-05-07',
    });
    expect(() => verifyTreatmentCattleAtSave(undefined, '5754', 'ひめこ',
      [sakura, { ...separate, earTag: '5754', name: 'ひめこ' }], [])).toThrow();
  });

  it('does not treat another birthday or public ID as the same cow', () => {
    const verified = verifyTreatmentCattleAtSave('77', '5754', 'ひめこ', [sakura], []);
    expect(resolveTreatmentAnimal({ targetNumber: '5754', ...verified },
      { cattle: [{ ...sakura, birthday: '2024-01-01' }], calves: [] })).toBeNull();
    expect(resolveTreatmentAnimal({ targetNumber: '5754', ...verified },
      { cattle: [{ ...sakura, identificationNumber: '0000009999' }], calves: [] })).toBeNull();
  });
});
