import { describe, expect, it } from 'vitest';
import { auditHistoricalCloudAnimals, historicalSources, historicalLedgers, type HistoricalCloudInspection, type HistoricalLedger } from './animalUidHistoricalAudit';

const farmId = 'farm-fixture';
const uid = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const otherUid = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const date = '2026-01-01';
function audit(current: HistoricalLedger['rows'], history: HistoricalLedger['rows'], overrides: Partial<HistoricalLedger>[] = []) {
  const sources: HistoricalLedger[] = historicalSources.flatMap(source => historicalLedgers.map(ledger => ({
    source, ledger, status: 'present' as const, rows: source === 'current' && ledger === 'cattle' ? current :
      source === 'legacy-ledger' && ledger === 'cattle' ? history : [],
    ...overrides.find(o => o.source === source && o.ledger === ledger),
  })));
  const inspection: HistoricalCloudInspection = { farmId, capturedAt: date, scope: 'historical-cloud-animal-review-only',
    unscopedDemoSourcesUnverified: false, sources };
  const before = JSON.stringify(inspection);
  const result = auditHistoricalCloudAnimals(farmId, inspection);
  expect(JSON.stringify(inspection)).toBe(before);
  expect(result.canWrite).toBe(false);
  return result;
}
const active = { id: 'idn:0123456789', identificationNumber: '0123456789', birthday: date, earTag: '1234', animalUid: uid };
const legacy = { id: 7, identificationNumber: '0123456789', birthday: date, earTag: '1234' };

describe('historical cloud identity review', () => {
  it('matches full identifier and birth only as a review candidate, never assigns UID', () => {
    const r = audit([active], [legacy]);
    expect(r.findings[0]).toMatchObject({ status: 'corroborated-review-only', reasons: [] });
    expect(r.historicalRowCount).toBe(1);
  });
  it('does not use historic numeric ID or short tag as identity', () => {
    const r = audit([{ ...active, id: '7' }], [{ id: 7, earTag: '1234' }]);
    expect(r.findings[0]).toMatchObject({ status: 'weak-evidence', reasons: ['ear-tag-only'] });
    expect(audit([{ ...active, id: '7' }], [{ id: 7 }]).findings[0].status).toBe('not-found-in-current');
  });
  it('preserves older-only records and never calls them deleted', () => {
    expect(audit([], [legacy]).findings[0]).toMatchObject({ status: 'not-found-in-current', reasons: [] });
  });
  it('blocks a mismatched UID, conflicting birth and contradictory stable IDs', () => {
    const r = audit([active], [{ ...legacy, animalUid: otherUid, birthday: '2025-01-01', syncId: 'idn:other' }]);
    expect(r.findings[0].reasons).toEqual(expect.arrayContaining(['conflicting-uid','conflicting-birth-date','conflicting-sync-id']));
  });
  it('blocks current tombstones, even when historical data is otherwise corroborated', () => {
    expect(audit([{ ...active, deletedAt: date }], [legacy]).findings[0].reasons).toContain('current-deleted');
  });
  it('marks missing current ledger rather than inventing absence', () => {
    const r = audit([], [legacy], [{ source:'current', ledger:'cattle', status:'missing', rows:undefined }]);
    expect(r.findings[0].reasons).toContain('current-source-unavailable');
    expect(r.sources.find(s => s.source === 'current' && s.ledger === 'cattle')).not.toHaveProperty('rowCount');
  });
  it('retains ambiguous rows from one source and refuses multiple candidates', () => {
    const r = audit([active,{ ...active,id:'other' }], [legacy,{ ...legacy,id:8 }]);
    expect(r.findings).toHaveLength(2);
    expect(r.findings.every(f => f.reasons.includes('duplicate-historical-identity') && f.reasons.includes('multiple-current-candidates'))).toBe(true);
  });
  it('flags potential calf-to-cattle promotion without merging ledgers', () => {
    const r = audit([active], [], [{ source:'legacy-snapshot', ledger:'calves', rows:[legacy] }]);
    expect(r.findings[0].reasons).toContain('cross-ledger-review');
  });
  it('blocks pending snapshot data, deleted historical rows and malformed UID', () => {
    const r = audit([active], [{ ...legacy, cloudSyncPending: true, deletedAt:date, animalUid:'invalid' }]);
    expect(r.findings[0].reasons).toEqual(expect.arrayContaining(['historical-pending','historical-deleted','invalid-historical-identity']));
  });
  it('keeps separate snapshot copies even when they share a UID and numeric ID', () => {
    const r = audit([active], [legacy], [
      { source:'scoped-snapshot', ledger:'cattle', rows:[legacy], exportedAt:date },
      { source:'legacy-snapshot', ledger:'cattle', rows:[legacy], exportedAt:date },
    ]);
    expect(r.findings).toHaveLength(3);
    expect(r.findings.every(f => f.status === 'corroborated-review-only')).toBe(true);
  });
  it('refuses a foreign or unavailable source presented with exposed records', () => {
    expect(() => audit([active], [], [{ source:'legacy-snapshot', ledger:'cattle', status:'farm-unverified', rows:[legacy] }])).toThrow();
  });
});
