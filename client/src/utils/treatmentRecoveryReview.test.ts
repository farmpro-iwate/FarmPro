import { describe, expect, it } from 'vitest';
import { treatmentRecoveryReviews } from './treatmentRecoveryReview';

const original = {
  id: 7, syncRecordId: 'care-7', recordType: '治療',
  targetNumber: '5754', targetName: 'ひめこ',
  treatmentDate: '2026-12-14', progress: '治療中',
};
const medication = {
  id: 8, recordType: '投薬', targetNumber: '5754',
  targetName: 'ひめこ', treatmentDate: '2026-12-16',
};
describe('home treatment recovery reminder (derived, never saved)', () => {
  it('waits 7 days from latest medicine and automatically marks unconfirmed at 10 days', () => {
    const records = [original, medication];
    const previous = structuredClone(records);
    expect(treatmentRecoveryReviews(records, '2026-12-22')).toHaveLength(0);
    expect(treatmentRecoveryReviews(records, '2026-12-23')).toMatchObject([
      { state: '確認待ち', latestDate: '2026-12-16', reviewDate: '2026-12-23' },
    ]);
    expect(treatmentRecoveryReviews(records, '2026-12-26')).toMatchObject([
      { state: '自動回復扱い（未確認）', automaticDate: '2026-12-26' },
    ]);
    expect(records).toEqual(previous);
  });
  it('shows automatic recovery briefly, then removes old treatments from home without mutating records', () => {
    const records = [original, medication];
    const preserved = JSON.stringify(records);
    expect(treatmentRecoveryReviews(records, '2026-12-26')).toMatchObject([
      { state: '自動回復扱い（未確認）' },
    ]);
    expect(treatmentRecoveryReviews(records, '2027-01-01')).toHaveLength(1);
    expect(treatmentRecoveryReviews(records, '2027-01-02')).toHaveLength(0);
    expect(treatmentRecoveryReviews(records, '2027-06-01')).toHaveLength(0);
    expect(JSON.stringify(records)).toBe(preserved);
  });

  it('does not revive a historical automatic recovery notice even for a months-old cow', () => {
    const older = [{ ...original, id: 9084, targetNumber: '9084', targetName: 'さちこ',
      treatmentDate: '2026-06-29' }];
    expect(treatmentRecoveryReviews(older, '2026-12-17')).toHaveLength(0);
  });

  it('never applies medical automatic recovery to a reproductive treatment', () => {
    const reproductive = { ...original, id: 9084, recordType: '繁殖治療',
      targetNumber: '9084', targetName: 'さちこ', treatmentDate: '2026-12-14',
      progress: '様子見' };
    const rows = [reproductive, { ...medication, targetNumber: '9084', targetName: 'さちこ' }];
    const snapshot = JSON.stringify(rows);
    expect(treatmentRecoveryReviews(rows, '2026-12-23')).toHaveLength(0);
    expect(treatmentRecoveryReviews(rows, '2026-12-26')).toHaveLength(0);
    expect(JSON.stringify(rows)).toBe(snapshot);
  });

  it('postpones review if additional medication was recorded', () => {
    expect(treatmentRecoveryReviews([... [original, medication], {
      ...medication, id: 9, treatmentDate: '2026-12-21',
    }], '2026-12-26')).toHaveLength(0);
  });
  it('never auto-recovers while another treatment appointment is scheduled', () => {
    expect(treatmentRecoveryReviews([
      { ...original, nextScheduledDate: '2026-12-30' }, medication,
    ], '2026-12-26')).toHaveLength(0);
  });
  it('explicitly recorded recovery takes precedence; same-animal unrelated medication does not get edited', () => {
    expect(treatmentRecoveryReviews([original, medication, {
      id: 9, recordType: '経過観察', targetNumber: '5754', targetName: 'ひめこ',
      treatmentDate: '2026-12-20', progress: '回復', treatmentCourseId: 'care-7',
    }], '2026-12-30')).toHaveLength(0);
  });
  it('avoids ambiguous or incomplete cattle identifiers', () => {
    expect(treatmentRecoveryReviews([{ ...original, targetName: '' }], '2026-12-31')).toHaveLength(0);
    expect(treatmentRecoveryReviews([{ ...original, targetNumber: 'TEMP-1' }], '2026-12-31')).toHaveLength(0);
  });
  it('never interprets missing or malformed dates as recovery', () => {
    expect(treatmentRecoveryReviews([{ ...original, treatmentDate: '' }], '2026-12-31')).toHaveLength(0);
    expect(treatmentRecoveryReviews([original], 'incorrect')).toHaveLength(0);
  });
});
