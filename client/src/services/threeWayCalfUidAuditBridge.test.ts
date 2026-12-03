import { describe, expect, it } from 'vitest';
import { buildLocalAnimalLinkSnapshot } from './localAnimalLinkSnapshot';
import { makeLocalAnimalLinkExport } from './localAnimalLinkExport';
import { compareThreeAnimalAuditExports, parseCloudCalfIdentityAudit } from './threeWayCalfUidAuditBridge';

const uid = '11111111-1111-4111-8111-111111111111';
const exportDevice = (id: number, calfNumber: string, animalUid: string) =>
  makeLocalAnimalLinkExport(buildLocalAnimalLinkSnapshot([
    { id, calfNumber, animalUid, identificationNumber: '0000006967', milkEndDate: '' },
  ], []), '2026-12-03T00:00:00Z');
const exportCloud = (calfNumber = '6967') => JSON.stringify({
  version: 1, atomicSnapshot: false,
  counts: { calves: 1, cattle: 0 },
  calves: [{ id: 'manual-calf:unique', animalUid: uid, calfNumber,
    identificationNumber: '0000006967', milkEndDate: '' }],
  cattle: [],
});

describe('offline, read-only authenticated audit export bridge', () => {
  it('compares three exports without changing their bytes or importing records', () => {
    const pc = exportDevice(3, '6967', uid);
    const phone = exportDevice(41, '6967', uid);
    const cloud = exportCloud();
    const output = compareThreeAnimalAuditExports(pc, phone, cloud);
    expect(output.confirmed).toEqual([uid]);
    expect(output.counts).toEqual({ pc: 1, phone: 1, cloud: 1 });
    expect(output.containsLiveDataChanges).toBe(false);
  });

  it('rejects invalid, truncated and mismatched-count cloud responses', () => {
    expect(() => parseCloudCalfIdentityAudit('{')).toThrow('読み取れません');
    expect(() => parseCloudCalfIdentityAudit(JSON.stringify({
      version: 1, atomicSnapshot: false,
      counts: { calves: 2, cattle: 0 }, calves: [{ id: 'a' }], cattle: [],
    }))).toThrow('頭数');
    expect(() => parseCloudCalfIdentityAudit(JSON.stringify({
      version: 1, atomicSnapshot: true,
      counts: { calves: 0, cattle: 0 }, calves: [], cattle: [],
    }))).toThrow('形式');
  });

  it('restricts input to identity fields and strips unrelated farm information', () => {
    const withExtra = JSON.stringify({
      version: 1, atomicSnapshot: false,
      counts: { calves: 1, cattle: 0 },
      calves: [{ id: 'a', animalUid: uid, calfNumber: '6967',
        note: 'private data', salePrice: 600000 }],
      cattle: [],
    });
    const out = parseCloudCalfIdentityAudit(withExtra);
    expect(out.calves).toEqual([{ id: 'a', animalUid: uid, calfNumber: '6967' }]);
    expect(JSON.stringify(out)).not.toContain('private data');
  });

  it('flags a real identity contradiction instead of certifying an identical UUID', () => {
    const result = compareThreeAnimalAuditExports(
      exportDevice(14, '仮-1111', uid),
      exportDevice(2, '5755', uid),
      exportCloud('5755'),
    );
    expect(result.confirmed).toEqual([]);
    expect(result.needsReview[0].reason).toBe('contradictory-identity');
  });

  it('never accepts a full farm backup in place of a local diagnostic export', () => {
    expect(() => compareThreeAnimalAuditExports(
      JSON.stringify({ calves: [] }), exportDevice(2, '6967', uid), exportCloud(),
    )).toThrow('診断ファイル');
  });
  it('round-trips cloud diagnostic with cattle rows without leaking extra fields', () => {
    const json = JSON.stringify({
      version: 1, atomicSnapshot: false,
      counts: { calves: 1, cattle: 1 },
      calves: [{ id: 'calf-1', calfNumber: '6967', animalUid: uid }],
      cattle: [{ id: 'cow-1', earTag: '1234', name: 'PRIVATE NAME', acquisitionPrice: 500000 }],
    });
    const safe = parseCloudCalfIdentityAudit(json);
    expect(safe.cattle).toEqual([{ id: 'cow-1', earTag: '1234' }]);
    expect(JSON.stringify(safe)).not.toContain('PRIVATE NAME');
    expect(parseCloudCalfIdentityAudit(JSON.stringify(safe)).counts.cattle).toBe(1);
  });

});
