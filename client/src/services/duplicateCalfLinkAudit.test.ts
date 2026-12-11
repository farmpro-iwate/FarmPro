import { describe, expect, it } from 'vitest';
import { auditDuplicateCalfLinks } from './duplicateCalfLinkAudit';

const calves = [
  { id: 11, calfNumber: 'TEMP-c1', birthday: '2026-11-11', calvingId: 'c1' },
  { id: 15, calfNumber: 'TEMP-c1', birthday: '2026-11-11', calvingId: 'c1' },
  { id: 20, calfNumber: '6967', birthday: '2026-08-29', calvingId: 'c2' },
];

describe('Issue #947 duplicate calf link audit', () => {
  it('reports two original children with the same calving but never changes or merges them', () => {
    const original = JSON.stringify(calves);
    const report = auditDuplicateCalfLinks(calves, [{ id: 'c1' }], {
      treatments: [{ id: 't1', targetCalfId: '15', targetNumber: 'TEMP-c1' }],
      feedingAlertActions: [{ id: 'f1', calfId: '11' }],
      sales: [{ id: 's1', targetType: '子牛', calfId: '15', calvingId: 'c1' }],
    });
    expect(report.groups).toHaveLength(1);
    expect(report.groups[0].candidates.map(x => x.directLinkTotal)).toEqual([1, 2]);
    expect(report.groups[0].sharedCalvingRecordCount).toBe(1);
    expect(report.canDeleteOrMerge).toBe(false);
    expect(JSON.stringify(calves)).toBe(original);
    expect(JSON.stringify(report)).not.toContain('TEMP-c1');
  });

  it('reports the current plan cloud capability separately from the legacy pending flag', () => {
    const originals = [
      { ...calves[0], cloudSyncPending: true },
      { ...calves[1], cloudSyncPending: true },
    ];
    const free = auditDuplicateCalfLinks(originals, [{ id: 'c1', calfId: '15' }], {}, false);
    expect(free.cloudSyncEnabled).toBe(false);
    expect(free.groups[0].candidates[1].cloudSyncPending).toBe(true);
    expect(free.canDeleteOrMerge).toBe(false);
    const standard = auditDuplicateCalfLinks(originals, [{ id: 'c1', calfId: '15' }], {}, true);
    expect(standard.cloudSyncEnabled).toBe(true);
    expect(standard.groups[0].candidates[1].cloudSyncPending).toBe(true);
    expect(standard.canDeleteOrMerge).toBe(false);
  });

  it('reports timestamps and the calving backlink without exposing device-local IDs', () => {
    const records = [
      { ...calves[0], createdAt: '2026-11-11T01:00:00.000Z', updatedAt: '2026-11-11T01:10:00.000Z' },
      { ...calves[1], createdAt: '2026-11-12T02:00:00.000Z', updatedAt: '2026-12-01T02:00:00.000Z',
        cloudSyncPending: true },
    ];
    const report = auditDuplicateCalfLinks(records, [{ id: 'c1', calfId: '15' }], {});
    expect(report.groups[0].candidates.map(x => x.calvingRecordPointsToThis)).toEqual(['no', 'yes']);
    expect(report.groups[0].candidates.map(x => x.registeredAt)).toEqual([
      '2026-11-11T01:00:00.000Z', '2026-11-12T02:00:00.000Z',
    ]);
    expect(report.groups[0].candidates[1].cloudSyncPending).toBe(true);
    expect(report.groups[0].candidates[0].recordDeleted).toBe(false);
    expect(JSON.stringify(report)).not.toContain('"15"');
  });

  it('leaves an ambiguous or absent calving backlink unknown, never choosing a record', () => {
    for (const records of [[], [{ id: 'c1' }], [{ id: 'c1', calfId: '999' }], [
      { id: 'c1', calfId: '11' }, { id: 'c1', calfId: '15' },
    ]]) {
      const report = auditDuplicateCalfLinks(calves, records, {});
      const expected = ['unknown', 'unknown'];
      expect(report.groups[0].candidates.map(x => x.calvingRecordPointsToThis)).toEqual(expected);
      expect(report.canDeleteOrMerge).toBe(false);
    }
  });

  it('does not allocate shared calving-only sales to either calf', () => {
    const report = auditDuplicateCalfLinks(calves, [], {
      sales: [{ id: 's1', targetType: '子牛', calvingId: 'c1', targetNumber: '' }],
    });
    expect(report.groups[0].unresolvedRecords).toBe(1);
    expect(report.groups[0].candidates.every(x => x.directLinkTotal === 0)).toBe(true);
  });

  it('does not guess links from birthdays or reused ear tags', () => {
    const report = auditDuplicateCalfLinks(calves, [], {
      vaccines: [{ id: 'v1', targetNumber: 'TEMP-c1' }],
      treatments: [{ id: 't1', targetNumber: 'TEMP-c1', treatmentDate: '2026-11-11' }],
    });
    expect(report.groups[0].candidates.every(x => x.directLinkTotal === 0)).toBe(true);
    expect(report.manualReviewRequired).toBe(true);
  });

  it('does not show unrelated calves, numeric IDs or sensitive record content', () => {
    const report = auditDuplicateCalfLinks(calves, [], {
      expenses: [{ id: 'e1', calfId: '11', amount: 10000, memo: 'private' }],
    });
    expect(report.groups[0].candidates.map(x => x.directLinkCounts.expenses)).toEqual([1, 0]);
    const output = JSON.stringify(report);
    for(const hidden of ['10000','private','"11"','"15"']) expect(output).not.toContain(hidden);
  });
});
