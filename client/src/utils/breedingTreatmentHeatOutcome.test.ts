import { describe, expect, it } from 'vitest';
import { heatAfterBreedingTreatment } from './breedingTreatmentHeatOutcome';

const source = {
  recordType: '繁殖治療', breedingTreatmentType: '発情誘起処置',
  targetNumber: '9084', targetName: 'さちこ', treatmentDate: '2026-06-29', progress: '様子見',
};
const heat = {
  cowEarTag: '9084', cowName: 'さちこ', heatDate: '2026-07-11',
  estrusType: '繁殖治療による発情' as const, breedingStatus: '発情確認',
};
describe('recorded heat following a breeding induction procedure (view only)', () => {
  it('shows an explicitly identified later heat and whether it was recorded as induced', () => {
    expect(heatAfterBreedingTreatment(source, [heat])).toEqual({ date: '2026-07-11', induced: true });
    expect(heatAfterBreedingTreatment(source, [{ ...heat, estrusType: '自然発情' }]))
      .toEqual({ date: '2026-07-11', induced: false });
  });
  it('does not claim success when heat is missing, earlier, canceled or belongs to another cow', () => {
    expect(heatAfterBreedingTreatment(source, [])).toBeNull();
    expect(heatAfterBreedingTreatment(source, [{ ...heat, heatDate: '2026-06-28' }])).toBeNull();
    expect(heatAfterBreedingTreatment(source, [{ ...heat, breedingStatus: '中止' }])).toBeNull();
    expect(heatAfterBreedingTreatment(source, [{ ...heat, cowEarTag: '1111' }])).toBeNull();
    expect(heatAfterBreedingTreatment(source, [{ ...heat, cowName: '別の牛' }])).toBeNull();
  });
  it('does not connect ordinary treatment or other reproductive procedures or completed/deleted care', () => {
    for (const row of [
      { ...source, recordType: '治療' },
      { ...source, breedingTreatmentType: '排卵誘起処置' },
      { ...source, progress: '繁殖終了' },
      { ...source, deletedAt: '2026-12-17' },
    ]) expect(heatAfterBreedingTreatment(row, [heat])).toBeNull();
  });
  it('does not attach a later breeding cycle to a months-old induction', () => {
    expect(heatAfterBreedingTreatment(source, [
      { ...heat, heatDate: '2026-10-12' },
    ])).toBeNull();
    expect(heatAfterBreedingTreatment(source, [
      { ...heat, heatDate: '2026-08-28' },
    ])).toEqual({ date: '2026-08-28', induced: true });
    expect(heatAfterBreedingTreatment(source, [
      { ...heat, heatDate: '2026-08-29' },
    ])).toBeNull();
  });
  it('takes the first subsequent valid heat and preserves all original records', () => {
    const later = { ...heat, heatDate: '2026-08-10', estrusType: '自然発情' as const };
    const rows = [later, heat];
    const snapshot = JSON.stringify({ source, rows });
    expect(heatAfterBreedingTreatment(source, rows)).toEqual({ date: '2026-07-11', induced: true });
    expect(JSON.stringify({ source, rows })).toBe(snapshot);
  });
});
