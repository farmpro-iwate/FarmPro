import { describe, expect, it } from 'vitest';
import { verifiedMedicationCourseLink } from './treatmentCourseMedicationLink';

const animal = { id: 10, earTag: '5754', name: 'ひめこ', birthday: '2020-03-12' };
const source = {
  id: 4, syncRecordId: 'farm-treatment:stable-4', recordType: '治療',
  targetNumber: '5754', targetName: 'ひめこ', treatmentDate: '2026-12-14',
};
const medication = {
  recordType: '投薬', targetNumber: '5754', targetName: 'ひめこ',
  treatmentDate: '2026-12-15', medicine: '確認用医薬品', dosage: '7mL',
};
const ledger = { cattle: [animal], calves: [] };

describe('explicit treatment course link for additional medication', () => {
  it('links uniquely verified source and medication to the saved stable course', () => {
    expect(verifiedMedicationCourseLink(source, medication, ledger)).toBe(source.syncRecordId);
  });
  it('preserves an already verified treatment course key', () => {
    expect(verifiedMedicationCourseLink({ ...source, treatmentCourseId: 'course:1' }, medication, ledger)).toBe('course:1');
  });
  it('rejects a course closed by a later recovery record', () => {
    const recovery = {
      ...source, id: 5, syncRecordId: 'farm-treatment:stable-5',
      treatmentDate: '2026-12-15', progress: '回復',
      treatmentCourseId: source.syncRecordId,
    };
    expect(() => verifiedMedicationCourseLink(source, medication, ledger, [source, recovery])).toThrow('回復済み');
  });
  it('allows an active course when history has no closing record', () => {
    expect(verifiedMedicationCourseLink(source, medication, ledger, [source])).toBe(source.syncRecordId);
  });
  it.each([
    [{ ...source, targetNumber: '5755' }, medication, ledger],
    [source, { ...medication, targetName: '別の牛' }, ledger],
    [source, medication, { cattle: [...ledger.cattle, { id: 11, earTag: '5754', name: '別牛' }], calves: [] }],
    [{ ...source, syncRecordId: undefined }, medication, ledger],
    [{ ...source, deletedAt: '2026-12-15' }, medication, ledger],
    [{ ...source, treatmentSyncDeletePending: true }, medication, ledger],
    [{ ...source, recordType: '予防' }, medication, ledger],
    [{ ...source, progress: '回復' }, medication, ledger],
    [{ ...source, progress: '繁殖終了' }, medication, ledger],
    [{ ...source, targetName: '別の牛' }, medication, ledger],
    [source, { ...medication, targetNumber: '' }, ledger],
    [source, medication, { cattle: [], calves: [] }],
    [source, medication, { cattle: [{ ...animal, name: '台帳では別名' }], calves: [] }],
    [source, { ...medication, treatmentDate: '2026-12-13' }, ledger],
    [source, { ...medication, recordType: '治療' }, ledger],
  ])('blocks ambiguous, changed, deleted, or invalid linkage', (src, next, current) => {
    expect(() => verifiedMedicationCourseLink(src, next, current)).toThrow();
  });
});
