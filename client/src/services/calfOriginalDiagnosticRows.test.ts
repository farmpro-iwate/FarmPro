import { describe, expect, it } from 'vitest';
import { buildCalfOriginalDiagnosticRows } from './calfOriginalDiagnosticRows';

describe('Issue #947 readonly original calf rows for PC/phone comparison', () => {
  it('keeps every original calf row even when ear tags are the same', () => {
    const rows = buildCalfOriginalDiagnosticRows([
      { id: 14, calfNumber: '6967', identificationNumber: '0000006967', birthday: '2026-09-01', calvingId: 'calving-a' },
      { id: 21, calfNumber: '6967', identificationNumber: '0000006967', birthday: '2026-09-01', calvingId: 'calving-a' },
      { id: 15, calfNumber: 'TEMP-1111', birthday: '2026-11-11' },
    ]);
    expect(rows).toHaveLength(3);
    expect(rows.filter(row => row.displayedEarTag === '6967')).toHaveLength(2);
    expect(rows.some(row => row.displayedEarTag === '耳標未装着')).toBe(true);
  });

  it('never exposes numeric local IDs, sync keys, finance or medical data', () => {
    const raw = [{ id: 43210, calfNumber: '5755', identificationNumber: '000005755', birthday: '2026-01-01',
      syncRecordId: 'private-sync-key', note: 'secret-note', salePrice: 999999, treatment: 'secret-treatment' }];
    const before = JSON.stringify(raw);
    const rows = buildCalfOriginalDiagnosticRows(raw);
    expect(rows[0]).toEqual({ rowNumber: 1, displayedEarTag: '5755',
      identificationNumber: '000005755', birthday: '2026-01-01', hasCalvingReference: false });
    const output = JSON.stringify(rows);
    for (const privatePart of ['43210', 'private-sync-key', 'secret-note', '999999', 'secret-treatment'])
      expect(output).not.toContain(privatePart);
    expect(JSON.stringify(raw)).toBe(before);
  });

  it('retains original count and preserves leading zeros', () => {
    const rows = buildCalfOriginalDiagnosticRows([
      { id: 1, calfNumber: '0007', identificationNumber: '0000000007', birthday: '2026-09-01' },
      { id: 2, calfNumber: '0008', identificationNumber: '0000000008' },
    ]);
    expect(rows.map(row => row.displayedEarTag)).toEqual(['0007', '0008']);
    expect(rows[0].identificationNumber).toBe('0000000007');
    expect(rows[1].birthday).toBe('未登録');
  });
});
