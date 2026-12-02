import { describe, expect, it } from 'vitest';
import { prepareAnimalIdentitySnapshot } from './animalSnapshotPreparation';
import { compareThreeSnapshotsWithProvenance } from './animalSnapshotProvenanceAudit';
import { buildAnimalIdentityReviewReport } from './animalIdentityReviewReport';
import { auditDoubleReadIdentity } from './animalDoubleReadAudit';

const make = (source: 'pc' | 'phone' | 'cloud',
  records: Array<Record<string, unknown> & { id: string | number }>,
  time = '2026-12-02T00:00:00.000Z') => ({
    preparation: prepareAnimalIdentitySnapshot('fixture-farm', source, records, []),
    capturedAt: time,
    collectionId: `${source}_capture_001`,
  });
describe('Issue #947 human-review-only identity report', () => {
  it('summarizes UID conflicts and does not silently certify animal count', () => {
    const input = [
      make('pc', [{ id: 14, calfNumber: '6967', animalUid: 'same-id' }]),
      make('phone', [{ id: 20, calfNumber: '1111', animalUid: 'same-id' }]),
      make('cloud', [{ id: 'remote', calfNumber: '6967', animalUid: 'same-id' }]),
    ];
    const before = JSON.stringify(input);
    const report = buildAnimalIdentityReviewReport(compareThreeSnapshotsWithProvenance(input));
    expect(report.items.some(item =>
      item.code === 'uid-attribute-conflict' && item.severity === 'critical')).toBe(true);
    expect(report.counts.critical).toBeGreaterThan(0);
    expect(report.officialAnimalCount).toBeNull();
    expect(report.migrationAllowed).toBe(false);
    expect(report.requiresHumanReview).toBe(true);
    expect(JSON.stringify(input)).toBe(before);
  });

  it('shows capture time gap as review item', () => {
    const report = buildAnimalIdentityReviewReport(compareThreeSnapshotsWithProvenance([
      make('pc', [], '2026-12-02T00:00:00.000Z'),
      make('phone', [], '2026-12-02T00:07:00.000Z'),
      make('cloud', [], '2026-12-02T00:01:00.000Z'),
    ]));
    expect(report.items).toContainEqual(expect.objectContaining({
      code: 'capture-time-gap', severity: 'review',
    }));
  });

  it('reports identity changes between two readings as critical', () => {
    const inputs = [
      make('pc', [{ id: 1, calfNumber: '6967' }]),
      make('phone', [{ id: 1, calfNumber: '6967' }]),
      make('cloud', [{ id: 'remote', calfNumber: '6967' }]),
    ];
    const double = auditDoubleReadIdentity(inputs[0].preparation,
      prepareAnimalIdentitySnapshot('fixture-farm', 'pc', [{ id: 1, calfNumber: '1111' }], []));
    const report = buildAnimalIdentityReviewReport(compareThreeSnapshotsWithProvenance(inputs), [double]);
    expect(report.items).toContainEqual(expect.objectContaining({
      code: 'changed-during-observation', severity: 'critical', source: 'pc',
    }));
  });

  it('requires human review even if no findings are present', () => {
    const report = buildAnimalIdentityReviewReport(compareThreeSnapshotsWithProvenance([
      make('pc', []), make('phone', []), make('cloud', []),
    ]));
    expect(report.items).toHaveLength(0);
    expect(report.requiresHumanReview).toBe(true);
    expect(report.officialAnimalCount).toBeNull();
  });

  it('refuses repeat-reading evidence from another farm', () => {
    const inputs = [make('pc', []), make('phone', []), make('cloud', [])];
    const other = auditDoubleReadIdentity(
      prepareAnimalIdentitySnapshot('different-farm', 'pc', [], []),
      prepareAnimalIdentitySnapshot('different-farm', 'pc', [], []),
    );
    expect(() => buildAnimalIdentityReviewReport(
      compareThreeSnapshotsWithProvenance(inputs), [other],
    )).toThrow('農場');
  });
});
