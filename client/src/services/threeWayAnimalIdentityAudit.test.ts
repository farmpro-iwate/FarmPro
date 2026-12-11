import { describe, expect, it } from 'vitest';
import { prepareAnimalIdentitySnapshot } from './animalSnapshotPreparation';
import { compareThreePreparedAnimalSnapshots } from './threeWayAnimalIdentityAudit';

const prepare = (source: 'pc' | 'phone' | 'cloud', calves: Array<Record<string, unknown> & { id: string | number }>, farmId = 'test-farm') =>
  prepareAnimalIdentitySnapshot(farmId, source, calves, []);

describe('Issue #947 complete three-source comparison without writes', () => {
  it('compares PC, phone and cloud while preserving raw counts and unknown canonical headcount', () => {
    const pc = prepare('pc', [{ id: 14, calfNumber: '6967', identificationNumber: '000000006967' }]);
    const phone = prepare('phone', [{ id: 14, calfNumber: '1111', identificationNumber: '000000001111' }]);
    const cloud = prepare('cloud', [{ id: 'calf:6967', calfNumber: '6967', identificationNumber: '000000006967' }]);
    const before = JSON.stringify([pc, phone, cloud]);
    const report = compareThreePreparedAnimalSnapshots([phone, cloud, pc]);
    expect(report.rawRecords).toEqual({
      pc: { calves: 1, cattle: 0 },
      phone: { calves: 1, cattle: 0 },
      cloud: { calves: 1, cattle: 0 },
    });
    expect(report.comparison.matches.map(x => x.kind)).toContain('candidate-identification');
    expect(report.comparison.canonicalAnimalCount).toBeNull();
    expect(report.migrationAllowed).toBe(false);
    expect(report.simultaneousSnapshot).toBe(false);
    expect(JSON.stringify([pc, phone, cloud])).toBe(before);
  });

  it('refuses comparison when PC, phone or cloud is missing', () => {
    const pc = prepare('pc', []);
    const cloud = prepare('cloud', []);
    expect(() => compareThreePreparedAnimalSnapshots([pc, cloud])).toThrow('3件');
    expect(() => compareThreePreparedAnimalSnapshots([pc, pc, cloud])).toThrow('重複');
  });

  it('refuses cross-farm input', () => {
    expect(() => compareThreePreparedAnimalSnapshots([
      prepare('pc', [], 'farm-a'), prepare('phone', [], 'farm-b'), prepare('cloud', [], 'farm-a'),
    ])).toThrow('農場ID');
  });

  it('refuses source snapshots with inconsistent raw row counts', () => {
    const pc = prepare('pc', [{ id: 1, calfNumber: '1001' }]);
    pc.rawCounts.calves = 99;
    expect(() => compareThreePreparedAnimalSnapshots([
      pc, prepare('phone', []), prepare('cloud', []),
    ])).toThrow('原本件数');
  });

  it('does not silently discard same-calving candidates', () => {
    const report = compareThreePreparedAnimalSnapshots([
      prepare('pc', [
        { id: 1, calfNumber: '1001', calvingId: 'calving-a' },
        { id: 2, calfNumber: '1002', calvingId: 'calving-a' },
      ]),
      prepare('phone', [{ id: 1, calfNumber: '1001', calvingId: 'calving-a' }]),
      prepare('cloud', [{ id: 'cloud-1', calfNumber: '1001', calvingId: 'calving-a' }]),
    ]);
    expect(report.rawRecords.pc.calves).toBe(2);
    expect(report.reviewRequired).toBe(true);
    expect(report.comparison.canonicalAnimalCount).toBeNull();
  });
});
