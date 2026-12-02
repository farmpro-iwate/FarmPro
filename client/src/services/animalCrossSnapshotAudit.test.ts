import { describe, expect, it } from 'vitest';
import { auditCrossSnapshots, type AnimalSnapshot } from './animalCrossSnapshotAudit';

const snapshot = (source: AnimalSnapshot['source'], calves: AnimalSnapshot['calves'], cattle: AnimalSnapshot['cattle'] = [], farmId = 'fixture-farm'): AnimalSnapshot =>
  ({ farmId, source, calves, cattle });

describe('Issue #947 supplied-snapshot audit (no mutation)', () => {
  it('does not match identical numeric IDs with different animal evidence', () => {
    const report = auditCrossSnapshots([
      snapshot('pc', [{ id: 14, calfNumber: '6967', birthday: '2026-09-01' }]),
      snapshot('phone', [{ id: 14, calfNumber: '1111', birthday: '2026-10-01' }]),
    ]);
    expect(report.matches).toEqual([]);
    expect(report.rawRowsBySource.pc).toBe(1);
    expect(report.rawRowsBySource.phone).toBe(1);
    expect(report.canonicalAnimalCount).toBeNull();
  });

  it('reports shared official identity as candidate, never a merge', () => {
    const report = auditCrossSnapshots([
      snapshot('pc', [{ id: 1, calfNumber: '6967', identificationNumber: '000000006967' }]),
      snapshot('phone', [{ id: 99, calfNumber: '6967', identificationNumber: '000000006967' }]),
    ]);
    expect(report.matches.map(m => m.kind)).toContain('candidate-identification');
    expect(report.matches.map(m => m.kind)).toContain('candidate-ear-tag');
    expect(report.canonicalAnimalCount).toBeNull();
  });

  it('reports conflicting UIDs for matching ear tags and leaves originals intact', () => {
    const pc = snapshot('pc', [{ id: 3, calfNumber: '6967', animalUid: 'uid-A' }]);
    const phone = snapshot('phone', [{ id: 4, calfNumber: '6967', animalUid: 'uid-B' }]);
    const before = JSON.stringify([pc, phone]);
    const report = auditCrossSnapshots([pc, phone]);
    expect(report.matches).toContainEqual(expect.objectContaining({ kind: 'uid-conflict', evidence: '6967' }));
    expect(JSON.stringify([pc, phone])).toBe(before);
  });

  it('keeps canonical count unknown even when the UID matches', () => {
    const report = auditCrossSnapshots([
      snapshot('pc', [{ id: 1, calfNumber: '6967', animalUid: 'same-uid' }]),
      snapshot('cloud', [{ id: 'cloud-key', calfNumber: '6967', animalUid: 'same-uid' }]),
    ]);
    expect(report.matches.map(m => m.kind)).toContain('confirmed-uid');
    expect(report.canonicalAnimalCount).toBeNull();
  });

  it('rejects comparing different farm snapshots and duplicated source labels', () => {
    expect(() => auditCrossSnapshots([
      snapshot('pc', [], [], 'farm-A'), snapshot('phone', [], [], 'farm-B'),
    ])).toThrow('農場IDが一致しない');
    expect(() => auditCrossSnapshots([
      snapshot('pc', []), snapshot('pc', []),
    ])).toThrow('取得元');
  });
});
