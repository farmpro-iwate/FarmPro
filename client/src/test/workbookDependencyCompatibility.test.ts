import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';

describe('installed Excel library compatibility', () => {
  // Synthetic data only. Check actual import/export (no mocks) so a dependency
  // update cannot silently reinterpret ear tags or Japanese text.
  it.each(['xlsx', 'biff8'] as const)('round-trips identifiers and Japanese records (%s)', (bookType) => {
    const rows = [
      ['耳標番号', '名号', '金額'],
      ['0001234567', '試験牛', 880],
      ['0000000001', '確認用', 0],
    ];
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), '試験記録');
    const bytes = XLSX.write(book, { bookType, type: 'array' });
    const restored = XLSX.read(bytes, { type: 'array' });
    expect(restored.SheetNames).toEqual(['試験記録']);
    expect(XLSX.utils.sheet_to_json(restored.Sheets['試験記録'], { header: 1, raw: true })).toEqual(rows);
  });
});
