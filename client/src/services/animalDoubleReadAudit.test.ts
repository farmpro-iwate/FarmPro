import { describe, expect, it } from 'vitest';
import { prepareAnimalIdentitySnapshot } from './animalSnapshotPreparation';
import { auditDoubleReadIdentity } from './animalDoubleReadAudit';

const make = (calves: Array<Record<string, unknown> & { id: string | number }>, source: 'pc' | 'phone' | 'cloud' = 'pc') =>
  prepareAnimalIdentitySnapshot('fixture-farm', source, calves, []);

describe('Issue #947 double-read identity observation', () => {
  it('detects raw row count changes and keeps both observations untouched', () => {
    const before = make([{ id: 1, calfNumber: '6967' }]);
    const after = make([{ id: 1, calfNumber: '6967' }, { id: 2, calfNumber: '1111' }]);
    const inputs = JSON.stringify([before, after]);
    const report = auditDoubleReadIdentity(before, after);
    expect(report.reasons).toContain('raw-row-count-changed');
    expect(report.reasons).toContain('identity-fields-changed');
    expect(report.beforeRows.calves).toBe(1);
    expect(report.afterRows.calves).toBe(2);
    expect(report.migrationAllowed).toBe(false);
    expect(JSON.stringify([before, after])).toBe(inputs);
  });

  it('detects a different animal under the same local numeric ID', () => {
    const report = auditDoubleReadIdentity(
      make([{ id: 14, calfNumber: '6967', birthday: '2026-09-01' }]),
      make([{ id: 14, calfNumber: '1111', birthday: '2026-10-01' }]),
    );
    expect(report.reasons).toEqual(['identity-fields-changed']);
    expect(report.stableIdentityObservation).toBe(false);
    expect(report.reviewRequired).toBe(true);
  });

  it('an equal identity-only observation is never approval to migrate', () => {
    const before = make([{ id: 1, calfNumber: '6967' }]);
    const after = make([{ id: 1, calfNumber: '6967' }]);
    const report = auditDoubleReadIdentity(before, after);
    expect(report.stableIdentityObservation).toBe(true);
    expect(report.reviewRequired).toBe(false);
    expect(report.migrationAllowed).toBe(false);
  });

  it('does not compare records from different farms or sources', () => {
    const before = make([{ id: 1, calfNumber: '6967' }]);
    const otherSource = make([{ id: 1, calfNumber: '6967' }], 'phone');
    expect(() => auditDoubleReadIdentity(before, otherSource)).toThrow('同一');
    const otherFarm = make([{ id: 1, calfNumber: '6967' }]);
    otherFarm.snapshot.farmId = 'other-farm';
    expect(() => auditDoubleReadIdentity(before, otherFarm)).toThrow('同一');
  });

  it('does not mistake a financial-only change for a proven stable raw record', () => {
    const before = make([{ id: 1, calfNumber: '6967', salePrice: 100 }]);
    const after = make([{ id: 1, calfNumber: '6967', salePrice: 200 }]);
    const report = auditDoubleReadIdentity(before, after);
    expect(report.stableIdentityObservation).toBe(true);
    expect(report.migrationAllowed).toBe(false);
  });
});
