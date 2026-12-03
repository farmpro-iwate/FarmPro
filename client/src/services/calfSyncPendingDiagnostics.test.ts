import { describe, expect, it } from 'vitest';
import { explainPendingCalfSync } from './calfSyncPendingDiagnostics';

describe('pending calf sync diagnostic is read-only', () => {
  it('does not diagnose a confirmed record', () => {
    expect(explainPendingCalfSync({ cloudSyncPending: false }, true)).toEqual([]);
  });
  it('flags an unidentified legacy calf and an unowned queue without mutating it', () => {
    const calf = { cloudSyncPending: true, syncRecordId: '', calvingId: '' };
    const before = JSON.stringify(calf);
    expect(explainPendingCalfSync(calf, false)).toEqual(expect.arrayContaining([
      expect.stringContaining('同期先の個体ID'),
      expect.stringContaining('この端末が再送できる記録'),
    ]));
    expect(JSON.stringify(calf)).toBe(before);
  });
  it('reports unresolved response acknowledgement as a clue, not a verified cause', () => {
    const record = { cloudSyncPending: true, syncRecordId: 'manual-calf:10',
      animalSyncAttempt: { calfNumber: '6967' } };
    expect(explainPendingCalfSync(record, true)).toEqual([
      expect.stringContaining('送信履歴が残っています'),
    ]);
  });
  it('treats generic pending metadata as inconclusive', () => {
    expect(explainPendingCalfSync({ cloudSyncPending: true, syncRecordId: 'abc' }, true))
      .toEqual([expect.stringContaining('詳細な原因はクラウドとの照合が必要')]);
  });
});
