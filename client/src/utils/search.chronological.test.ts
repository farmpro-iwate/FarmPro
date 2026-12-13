import { describe, expect, it } from 'vitest';
import { sortChronologically } from './search';

describe('sortChronologically', () => {
  const rows = [
    { id: 'missing', date: '' },
    { id: 'older', date: '2026-02-01' },
    { id: 'same-a', date: '2026-12-01' },
    { id: 'invalid', date: '2026-02-30' },
    { id: 'same-b', date: '2026-12-01' },
    { id: 'newer', date: '2026-12-13' },
  ];
  it('shows newest event dates first, keeps equal dates stable, and missing dates last', () => {
    const original = rows.map(row => ({ ...row }));
    expect(sortChronologically(rows, row => row.date).map(row => row.id))
      .toEqual(['newer', 'same-a', 'same-b', 'older', 'missing', 'invalid']);
    expect(rows).toEqual(original);
  });
  it('shows upcoming schedule dates first and missing dates last', () => {
    expect(sortChronologically(rows, row => row.date, 'upcoming').map(row => row.id))
      .toEqual(['older', 'same-a', 'same-b', 'newer', 'missing', 'invalid']);
  });
  it('uses timestamps for times on the same day', () => {
    const events = [
      { date: '2026-12-13T10:00:00+09:00' },
      { date: '2026-12-13T12:00:00+09:00' },
    ];
    expect(sortChronologically(events, row => row.date)).toEqual([events[1], events[0]]);
  });
});
