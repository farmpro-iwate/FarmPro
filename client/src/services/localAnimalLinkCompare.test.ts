import { describe, expect, it } from 'vitest';
import { buildLocalAnimalLinkSnapshot } from './localAnimalLinkSnapshot';
import { makeLocalAnimalLinkExport } from './localAnimalLinkExport';
import { compareDeviceAuditFiles, parseLocalAnimalAudit } from './localAnimalLinkCompare';

describe('offline PC-phone animal ID comparison', () => {
  it('rejects ordinary backups and invalid data rather than importing them', () => {
    expect(() => parseLocalAnimalAudit('{"calves":[]}')).toThrow('診断ファイル');
    expect(() => parseLocalAnimalAudit('{')).toThrow('JSONファイル');
  });
  it('detects same sync ID but different ear tags and per-device pending records', () => {
    const pc = buildLocalAnimalLinkSnapshot([
      { id: 3, calfNumber: '6967', syncRecordId: 'manual-calf:abc', cloudSyncPending: true },
      { id: 4, calfNumber: '6891' },
    ], []);
    const phone = buildLocalAnimalLinkSnapshot([
      { id: 91, calfNumber: '6968', syncRecordId: 'manual-calf:abc' },
      { id: 92, calfNumber: '6892', syncRecordId: 'manual-calf:def' },
    ], []);
    const parsedPc = parseLocalAnimalAudit(makeLocalAnimalLinkExport(pc, '2026-12-03T00:00:00Z'));
    const parsedPhone = parseLocalAnimalAudit(makeLocalAnimalLinkExport(phone, '2026-12-03T00:00:00Z'));
    const result = compareDeviceAuditFiles(parsedPc, parsedPhone);
    expect(result.pcCount).toBe(2);
    expect(result.phoneCount).toBe(2);
    expect(result.differing).toEqual([{
      key: 'manual-calf:abc', pcEarTag: '6967', phoneEarTag: '6968',
    }]);
    expect(result.pendingPc).toEqual(['6967']);
    expect(result.unverifiedPc).toEqual(['6891']);
    expect(result.onlyPhone).toEqual(['6892']);
    expect(result.matched).toBe(0);
  });
  it('preserves milk-end differences across exported PC and phone snapshots', () => {
    const pc = buildLocalAnimalLinkSnapshot([
      { id: 12, syncRecordId: 'manual-calf:6967', calfNumber: '6967',
        milkEndDate: '2026-11-28' },
    ], []);
    const phone = buildLocalAnimalLinkSnapshot([
      { id: 18, syncRecordId: 'manual-calf:6967', calfNumber: '6967',
        milkEndDate: '' },
    ], []);
    const output = compareDeviceAuditFiles(
      parseLocalAnimalAudit(makeLocalAnimalLinkExport(pc, '2026-12-03T00:00:00Z')),
      parseLocalAnimalAudit(makeLocalAnimalLinkExport(phone, '2026-12-03T00:00:00Z')),
    );
    expect(output.differing).toEqual([{
      key: 'manual-calf:6967', pcEarTag: '6967', phoneEarTag: '6967',
    }]);
  });

  it('does not trust legacy-derived cloud keys in imported cross-device reports', () => {
    const pc = buildLocalAnimalLinkSnapshot([
      { id: 14, calfNumber: 'TEMP-1111', syncRecordId: 'local-calf:14' },
    ], []);
    const phone = buildLocalAnimalLinkSnapshot([
      { id: 14, calfNumber: '5755', syncRecordId: 'local-calf:14' },
    ], []);
    const out = compareDeviceAuditFiles(pc, phone);
    expect(out.matched).toBe(0);
    expect(out.unverifiedPc).toEqual(['TEMP-1111']);
    expect(out.unverifiedPhone).toEqual(['5755']);
  });

  it('flags non-reciprocal calving and calf links without modifying snapshots', () => {
    const pc = buildLocalAnimalLinkSnapshot([
      { id: 1, calfNumber: '6613', calvingId: 'birth-1' },
    ], [{ id: 'birth-1', calfId: '2', registeredToCalfLedger: true }]);
    const phone = buildLocalAnimalLinkSnapshot([], []);
    const before = JSON.stringify({ pc, phone });
    expect(compareDeviceAuditFiles(pc, phone).localLinkWarningsPc).toHaveLength(2);
    expect(JSON.stringify({ pc, phone })).toBe(before);
  });
});
