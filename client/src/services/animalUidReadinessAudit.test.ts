import { describe, expect, it } from 'vitest';
import { auditAnimalUidReadiness, type AuditAnimalRow } from './animalUidReadinessAudit';

const calf = (id: number, calfNumber: string, calvingId = ''): AuditAnimalRow =>
  ({ id, calfNumber, calvingId, birthday: '2026-09-01' });

describe('Issue #947 read-only UID readiness audit', () => {
  it('detects a 5-row/4-visible style suspected duplicate without hiding or removing originals', () => {
    const calves = [calf(1, '1001', 'birth-1'), calf(2, '1002', 'birth-2'),
      calf(3, '1003', 'birth-3'), calf(4, '1004', 'birth-4'), calf(5, '1005', 'birth-4')];
    const before = JSON.stringify(calves);
    const report = auditAnimalUidReadiness(calves, []);
    expect(report.rawCalves).toBe(5);
    expect(report.rawTotal).toBe(5);
    expect(report.reviewRowCount).toBe(2);
    expect(report.findings).toContainEqual({
      type: 'shared-calving', refs: ['calf:4', 'calf:5'], evidence: 'birth-4',
    });
    expect(JSON.stringify(calves)).toBe(before);
  });

  it('does not mistake device-local numeric IDs across cattle and calves for identity', () => {
    const report = auditAnimalUidReadiness(
      [calf(14, '6967', 'birth-a')],
      [{ id: 14, earTag: '1111', birthday: '2026-08-01' }],
    );
    expect(report.rawTotal).toBe(2);
    expect(report.findings).toEqual([]);
    expect(report.unflaggedRowCount).toBe(2);
  });

  it('reports duplicate UID or national identifier as conflicts, not as confirmed merges', () => {
    const report = auditAnimalUidReadiness(
      [{ ...calf(1, '1001'), animalUid: 'uid-one', identificationNumber: '0000000001' },
       { ...calf(2, '1002'), animalUid: 'uid-one', identificationNumber: '0000000001' }],
      [],
    );
    expect(report.uidPresent).toBe(2);
    expect(report.findings.map(x => x.type)).toEqual(['duplicate-identification', 'duplicate-uid']);
    expect(report.reviewRowCount).toBe(2);
  });

  it('reports calf to cattle promotion reference without altering either record', () => {
    const source = calf(9, '9876');
    const mature = { id: 2, earTag: '9876', sourceCalfId: 9 };
    const report = auditAnimalUidReadiness([source], [mature]);
    expect(report.findings.map(x => x.type)).toContain('promotion-reference');
    expect(report.findings.map(x => x.type)).toContain('shared-ear-tag');
    expect(mature).toEqual({ id: 2, earTag: '9876', sourceCalfId: 9 });
  });

  it('flags unidentifiable temporary-number calves and counts missing UID', () => {
    const report = auditAnimalUidReadiness(
      [{ id: 1, calfNumber: 'TEMP-1' }, { id: 2, calfNumber: 'TEMP-2' }], [],
    );
    expect(report.uidMissing).toBe(2);
    expect(report.findings.filter(x => x.type === 'missing-identity')).toHaveLength(2);
    expect(report.reviewRowCount).toBe(2);
    expect(report.scope).toBe('single-snapshot-only');
  });

  it('reports the same ear tag as a candidate and never auto-assigns UID', () => {
    const rows = [calf(1, '6967'), calf(2, '6967')];
    const result = auditAnimalUidReadiness(Object.freeze(rows), []);
    expect(result.findings.some(x => x.type === 'shared-ear-tag')).toBe(true);
    expect(rows.every(row => row.animalUid === undefined)).toBe(true);
  });
});
