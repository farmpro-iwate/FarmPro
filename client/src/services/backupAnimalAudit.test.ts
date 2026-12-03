import { describe, expect, it } from 'vitest';
import { auditFromFarmProBackup } from './backupAnimalAudit';

const backup = () => ({
  format: 'farmpro-backup', schemaVersion: 5, appVersion: 'test',
  exportedAt: '2026-12-03T00:00:00Z', farm: { id: 'isolated-fixture', name: 'Fixture' },
  stores: {
    calves: [{ id: 2, calfNumber: '5755', animalUid: '11111111-1111-4111-8111-111111111111',
      calvingId: 'birth-a', milkEndDate: '', treatmentNote: 'PRIVATE-DO-NOT-EXPORT' }],
    calvings: [{ id: 'birth-a', calfId: '2', registeredToCalfLedger: true, memo: 'PRIVATE' }],
    sales: [{ id: 'sale-a', salePrice: 1000000 }],
    treatments: [{ id: 'med-a', memo: 'SECRET' }],
  },
});
describe('read-only identity audit from existing FarmPro backup', () => {
  it('projects only allowable calf and calving identity fields without mutating the backup', () => {
    const data = backup();
    const before = JSON.stringify(data);
    const result = auditFromFarmProBackup(before);
    expect(result.farmId).toBe('isolated-fixture');
    expect(result.snapshot.calves).toHaveLength(1);
    expect(result.snapshot.calves[0].calfNumber).toBe('5755');
    expect(result.snapshot.calves[0].milkEndDate).toBe('');
    expect(result.snapshot.calvings[0].calfId).toBe('2');
    expect(JSON.stringify(result)).not.toContain('PRIVATE');
    expect(JSON.stringify(result)).not.toContain('1000000');
    expect(JSON.stringify(data)).toBe(before);
  });
  it('rejects invalid full backups and never restores data', () => {
    expect(() => auditFromFarmProBackup('{"calves":[]}')).toThrow('バックアップ');
    expect(() => auditFromFarmProBackup('{')).toThrow('読み取れません');
    const data = backup();
    data.stores.calves = [{ id: 2.5, calfNumber: '5755' }] as typeof data.stores.calves;
    expect(() => auditFromFarmProBackup(JSON.stringify(data))).toThrow('安全に確認');
  });
  it('keeps original leading zeros in full identification number and preserves milking state', () => {
    const data = backup();
    data.stores.calves[0].calfNumber = '0067';
    data.stores.calves[0].milkEndDate = '2026-11-28';
    const result = auditFromFarmProBackup(JSON.stringify(data));
    expect(result.snapshot.calves[0].calfNumber).toBe('0067');
    expect(result.snapshot.calves[0].milkEndDate).toBe('2026-11-28');
  });
  it('compares two backups only within the same farm and reports mismatching calving links', async () => {
    const { compareTwoFarmProBackups } = await import('./backupAnimalAudit');
    const pc = backup();
    const phone = backup();
    phone.stores.calves[0].calfNumber = '仮-1111';
    phone.stores.calvings[0].calfId = '14';
    const output = compareTwoFarmProBackups(JSON.stringify(pc), JSON.stringify(phone));
    expect(output.comparison.pcCount).toBe(1);
    expect(output.comparison.phoneCount).toBe(1);
    expect(output.pcCalves.map(c => c.calfNumber)).toEqual(['5755']);
    expect(output.phoneCalves.map(c => c.calfNumber)).toEqual(['仮-1111']);
    expect(output.pcCalves[0].milkEndDate).toBe('');
    expect(output.comparison.differing).toHaveLength(0); // No authoritative sync key was supplied.
    expect(output.comparison.localLinkWarningsPhone).toHaveLength(2);
    phone.farm.id = 'other-farm';
    expect(() => compareTwoFarmProBackups(JSON.stringify(pc), JSON.stringify(phone))).toThrow('農場ID');
  });

});
