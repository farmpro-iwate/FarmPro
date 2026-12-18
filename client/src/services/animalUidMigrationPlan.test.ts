import { describe, expect, it } from 'vitest';
import { planAnimalUidMigration, type MigrationRow, type MigrationSnapshot } from './animalUidMigrationPlan';

const farm = 'fixture-farm';
const uid = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const uid2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const timestamp = '2026-12-18T00:00:00Z';
const idn = '0123456789';
const base = { identificationNumber: idn, birthday: '2026-01-01', cloudSyncPending: false };
const pc = (overrides: Partial<MigrationRow> = {}): MigrationRow => ({ ...base, id: 1, syncRecordId: 'manual-calf:one', ...overrides });
const phone = (overrides: Partial<MigrationRow> = {}): MigrationRow => ({ ...base, id: 91, syncRecordId: 'manual-calf:one', ...overrides });
const cloud = (overrides: Partial<MigrationRow> = {}): MigrationRow => ({ ...base, id: 'manual-calf:one', ...overrides });
function snapshots(a: readonly MigrationRow[] = [], b: readonly MigrationRow[] = [], c: readonly MigrationRow[] = []): MigrationSnapshot[] {
  return (['pc', 'phone', 'cloud'] as const).map((source, i) => ({
    source, farmId: farm, capturedAt: timestamp, complete: true, calves: [a,b,c][i], cattle: [],
  }));
}
const plan = (s: readonly MigrationSnapshot[]) => planAnimalUidMigration(farm, s);

describe('three-source animal UID migration review', () => {
  it('recognizes the same UID and transport ID across devices despite different local IDs', () => {
    const result = plan(snapshots([pc({ animalUid: uid })], [phone({ animalUid: uid.toUpperCase() })], [cloud({ animalUid: uid })]));
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0]).toMatchObject({ status: 'consistent-uid', missingSources: [], reasons: [] });
    expect(result.groups[0].refs.map(r => r.id)).toEqual([1, 91, 'manual-calf:one']);
    expect(result.canWrite).toBe(false);
  });
  it('reports matching legacy identities as candidates, never allocates or adopts an ID', () => {
    const data = snapshots([Object.freeze(pc())], [Object.freeze(phone())], [Object.freeze(cloud())]);
    const before = JSON.stringify(data);
    for (const s of data) { Object.freeze(s.calves); Object.freeze(s.cattle); Object.freeze(s); }
    const result = plan(Object.freeze(data));
    expect(result.groups[0].status).toBe('review-candidate');
    expect(result.canWrite).toBe(false);
    expect(JSON.stringify(data)).toBe(before);
    expect(JSON.stringify(result)).not.toContain('animalUid');
  });
  it('identifies a candidate to review when one existing UID is present, but does not adopt it', () => {
    const result = plan(snapshots([pc({ animalUid: uid })], [phone()], [cloud()]));
    expect(result.groups[0].status).toBe('review-candidate');
    expect(result.canWrite).toBe(false);
  });
  it('does not match names, short ear tags, or numeric local IDs', () => {
    const same = { id: 12, name: 'やすこ', calfNumber: '1234', cloudSyncPending: false };
    const result = plan(snapshots([same], [same]));
    expect(result.groups.map(g => g.status)).toEqual(['unmatched','unmatched']);
    expect(result.evidence[0].type).toBe('weak-ear-tag');
  });
  it('does not turn the same full ID with different birth dates into a candidate', () => {
    const result = plan(snapshots([pc()], [phone({ birthday: '2025-01-01' })], [cloud()]));
    expect(result.groups[0]).toMatchObject({ status: 'blocked', reasons: ['conflicting-birth-date'] });
  });
  it('blocks contradictory stable IDs even when full ID and date agree', () => {
    const result = plan(snapshots([pc()], [phone({ syncRecordId: 'manual-calf:other' })], [cloud()]));
    expect(result.groups[0].reasons).toContain('conflicting-sync-id');
  });
  it('blocks two UIDs for the same animal', () => {
    const result = plan(snapshots([pc({ animalUid: uid })], [phone({ animalUid: uid2 })], [cloud()]));
    expect(result.groups[0].reasons).toContain('conflicting-uid');
  });
  it('blocks one UID if the official IDs disagree', () => {
    const result = plan(snapshots([pc({ animalUid: uid })], [phone({ animalUid: uid, identificationNumber: '9999999999' })], [cloud({ animalUid: uid })]));
    expect(result.groups[0].reasons).toContain('conflicting-national-id');
  });
  it('blocks transport ID alone, even when it is not a weak legacy transport ID', () => {
    const result = plan(snapshots([pc({ identificationNumber: '', birthday: '' })], [phone({ identificationNumber: '', birthday: '' })], [cloud({ identificationNumber: '', birthday: '' })]));
    expect(result.groups[0]).toMatchObject({ status: 'blocked', reasons: ['insufficient-corroboration'] });
  });
  it('blocks a transitive bridge without directly corroborating all pairs', () => {
    const a = pc({ animalUid: uid, identificationNumber: '' });
    const b = phone({ animalUid: uid });
    const c = cloud({ animalUid: undefined });
    expect(plan(snapshots([a],[b],[c])).groups[0].reasons).toContain('insufficient-corroboration');
  });
  it('does not match historical ear-based cloud transport IDs by themselves', () => {
    const a = pc({ syncRecordId: 'ear:1234', identificationNumber: '', birthday: '' });
    const b = cloud({ id: 'ear:1234', identificationNumber: '', birthday: '' });
    const result = plan(snapshots([a],[],[b]));
    expect(result.groups).toHaveLength(2);
    expect(result.groups.every(g => g.status === 'blocked')).toBe(true);
    expect(result.evidence.some(e => e.type === 'weak-sync-id')).toBe(true);
  });
  it('does not merge twins or ambiguous historical calving linkage', () => {
    const a = { id: 5, calvingId: 'birth-twin', cloudSyncPending: false };
    const b = { id: 6, calvingId: 'birth-twin', cloudSyncPending: false };
    const result = plan(snapshots([a,b]));
    expect(result.groups).toHaveLength(2);
    expect(result.groups.every(g => g.reasons.includes('weak-calving-link'))).toBe(true);
  });
  it('keeps every duplicate source row visible and blocks the group', () => {
    const result = plan(snapshots([pc(),pc()], [phone()], [cloud()]));
    expect(result.recordCount).toBe(4);
    expect(result.groups[0].refs.map(r => r.rowIndex)).toEqual([0,1,0,0]);
    expect(result.groups[0].reasons).toContain('duplicate-source-row-id');
    expect(result.groups[0].reasons).toContain('multiple-rows-per-source');
  });
  it.each([true, undefined])('blocks pending or unconfirmed device records (%s)', cloudSyncPending => {
    const result = plan(snapshots([pc({ cloudSyncPending })], [phone()], [cloud()]));
    expect(result.groups[0].reasons).toContain('pending-or-unconfirmed');
  });
  it('never revives a deleted cloud record', () => {
    const result = plan(snapshots([pc()], [phone()], [cloud({ deletedAt: timestamp })]));
    expect(result.groups[0].reasons).toContain('deleted-record');
  });
  it('reports missing sources without claiming an animal was deleted', () => {
    const result = plan(snapshots([pc({ animalUid: uid })], [], [cloud({ animalUid: uid })]));
    expect(result.groups[0]).toMatchObject({ status: 'review-candidate', missingSources: ['phone'] });
    expect(result.groups[0].reasons).toContain('missing-source');
  });
  it('blocks cross-ledger identity and same-device promotion separately; cloud local references are not trusted', () => {
    const data = snapshots([pc({ animalUid: uid })], [], [cloud({ animalUid: uid })]);
    data[0].cattle = [{ ...base, id: 9, sourceCalfId: 1, animalUid: uid }];
    data[1].cattle = [{ id: 1, sourceCalfId: 1, cloudSyncPending: false }];
    data[2].cattle = [{ id: 'idn:unrelated', sourceCalfId: 1 }];
    const result = plan(data);
    expect(result.groups).toHaveLength(4);
    expect(result.evidence.some(e => e.type === 'cross-ledger-identity')).toBe(true);
    expect(result.evidence.filter(e => e.type === 'local-promotion-reference').every(e => e.refs.every(r => r.source !== 'cloud'))).toBe(true);
    expect(result.groups.find(g => g.refs.some(r => r.source === 'cloud' && r.ledger === 'cattle'))?.status).toBe('unmatched');
  });
  it('blocks malformed UID values and invalid birth aliases', () => {
    const result = plan(snapshots([pc({ animalUid: 'not-a-uuid', birthDate: '2026-01-02' })], [phone()], [cloud()]));
    expect(result.groups[0].reasons).toContain('invalid-uid');
    expect(result.groups[0].reasons).toContain('conflicting-birth-date');
  });
  it('uses no numeric full ID coercion, preserving leading zeros', () => {
    const result = plan(snapshots([pc({ identificationNumber: 123456789, syncRecordId: undefined })], [phone({ syncRecordId: undefined })]));
    expect(result.groups).toHaveLength(2);
  });
  it.each(['missing','duplicate','other-farm','partial','invalid-time'] as const)('rejects incomplete or wrong-scope inputs (%s)', mode => {
    const data = snapshots([pc()],[phone()],[cloud()]);
    if (mode === 'missing') data.pop();
    if (mode === 'duplicate') data[1].source = 'pc';
    if (mode === 'other-farm') data[1].farmId = 'other-farm';
    if (mode === 'partial') data[1].complete = false;
    if (mode === 'invalid-time') data[1].capturedAt = 'invalid';
    expect(() => plan(data)).toThrow('移行計画を作成していません');
  });
  it('accounts for empty snapshots without inventing animals', () => {
    const result = plan(snapshots());
    expect(result.recordCount).toBe(0);
    expect(result.groups).toEqual([]);
    expect(result.canWrite).toBe(false);
  });
});
