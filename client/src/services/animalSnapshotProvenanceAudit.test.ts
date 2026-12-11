import { describe, expect, it } from 'vitest';
import { prepareAnimalIdentitySnapshot } from './animalSnapshotPreparation';
import { compareThreeSnapshotsWithProvenance, type SnapshotWithProvenance } from './animalSnapshotProvenanceAudit';

const make = (source: 'pc' | 'phone' | 'cloud', capturedAt: string, collectionId: string): SnapshotWithProvenance => ({
  preparation: prepareAnimalIdentitySnapshot('farm-fixture', source, [
    { id: source === 'cloud' ? 'calving:fake' : 14, calfNumber: '6967' },
  ], []),
  capturedAt, collectionId,
});
describe('Issue #947 snapshot provenance safety gate', () => {
  it('preserves three independent capture times and requires manual review even for close captures', () => {
    const result = compareThreeSnapshotsWithProvenance([
      make('pc', '2026-12-02T00:00:00.000Z', 'pc_run_001'),
      make('phone', '2026-12-02T00:00:10.000Z', 'phone_run_001'),
      make('cloud', '2026-12-02T00:00:20.000Z', 'cloud_run_001'),
    ]);
    expect(result.spreadMilliseconds).toBe(20_000);
    expect(result.timingReviewRequired).toBe(false);
    expect(result.simultaneousSnapshot).toBe(false);
    expect(result.migrationAllowed).toBe(false);
    expect(result.comparison.reviewRequired).toBe(true);
    expect(result.captures.phone.collectionId).toBe('phone_run_001');
  });

  it('flags a ten-minute capture skew but never drops rows', () => {
    const result = compareThreeSnapshotsWithProvenance([
      make('pc', '2026-12-02T00:00:00.000Z', 'pc_run_002'),
      make('phone', '2026-12-02T00:10:00.000Z', 'phone_run_002'),
      make('cloud', '2026-12-02T00:04:00.000Z', 'cloud_run_002'),
    ]);
    expect(result.timingReviewRequired).toBe(true);
    expect(result.spreadMilliseconds).toBe(600_000);
    expect(result.comparison.rawRecords.pc.calves).toBe(1);
    expect(result.comparison.rawRecords.phone.calves).toBe(1);
  });

  it('rejects invalid timestamps and duplicated capture identifiers', () => {
    const a = make('pc', '2026-12-02T00:00:00.000Z', 'run_0001');
    const b = make('phone', '2026-12-02T00:01:00.000Z', 'run_0001');
    const c = make('cloud', '2026-12-02T00:02:00.000Z', 'run_0003');
    expect(() => compareThreeSnapshotsWithProvenance([a, b, c])).toThrow('重複');
    expect(() => compareThreeSnapshotsWithProvenance([
      a, { ...b, collectionId: 'run_0002', capturedAt: '2026-13-02T00:01:00.000Z' }, c,
    ])).toThrow('取得時刻');
  });

  it('refuses missing source and incompatible farm identities', () => {
    const a = make('pc', '2026-12-02T00:00:00.000Z', 'run_0001');
    const b = make('phone', '2026-12-02T00:01:00.000Z', 'run_0002');
    const c = make('cloud', '2026-12-02T00:02:00.000Z', 'run_0003');
    expect(() => compareThreeSnapshotsWithProvenance([a, b])).toThrow('3件');
    c.preparation.snapshot.farmId = 'another-farm';
    expect(() => compareThreeSnapshotsWithProvenance([a, b, c])).toThrow('農場ID');
  });
});
