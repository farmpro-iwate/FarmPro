import { describe, expect, it } from 'vitest';
import { inspectSoldCalvesFromBackup } from './backupSoldCalfReview';

const fixture = (calves: Record<string, unknown>[], sales: Record<string, unknown>[]) =>
  JSON.stringify({
    format: 'farmpro-backup', schemaVersion: 5,
    stores: { calves, sales, treatments: [{ id: 'private', memo: 'PRIVATE' }] },
  });

describe('read-only calf sale identity diagnostic for offline backups', () => {
  it('flags sale 5755 attached to multiple calves through repeated legacy calving ID', () => {
    const result = inspectSoldCalvesFromBackup(fixture([
      { id: 2, calfNumber: '5755', calvingId: 'birth-shared', managementStatus: '販売済み' },
      { id: 14, calfNumber: '仮-1111', calvingId: 'birth-shared', managementStatus: '育成中' },
    ], [{
      id: 'sale-5755', targetType: '子牛', status: '販売済み',
      calfId: '2', targetNumber: '5755', calvingId: 'birth-shared',
      salePrice: '1000000', buyer: 'PRIVATE',
    }]));
    expect(result.findings.some(f => f.kind === 'one-sale-matches-multiple-calves'
      && f.calfId === '14' && f.saleIds.includes('sale-5755'))).toBe(true);
    expect(result.mutationAllowed).toBe(false);
    expect(JSON.stringify(result)).not.toContain('1000000');
    expect(JSON.stringify(result)).not.toContain('PRIVATE');
  });

  it('flags sold calf lacking a matching sale without creating one', () => {
    const result = inspectSoldCalvesFromBackup(fixture([
      { id: 6, calfNumber: '6892', managementStatus: '販売済み' },
    ], []));
    expect(result.findings).toContainEqual({
      kind: 'sold-status-without-sale', calfId: '6', saleIds: [],
    });
  });

  it('rejects non-backup or malformed payloads', () => {
    expect(() => inspectSoldCalvesFromBackup('not-json')).toThrow('読み取れません');
    expect(() => inspectSoldCalvesFromBackup(JSON.stringify({
      format: 'wrong', stores: { calves: [], sales: [] },
    }))).toThrow('安全に確認');
  });
});
