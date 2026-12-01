import { describe, expect, it } from 'vitest';
import { previewSnapshotReceiveSafety } from './snapshotReceiveSafetyPreview';

describe('snapshot receive safety preflight (standalone, read-only)', () => {
  it('blocks a pending calf even if snapshot business fields are identical', () => {
    const stores = { calves: [{ id: 14, calfNumber: 'TEMP-1111', cloudSyncPending: true, animalSyncBase: null }] };
    const before = JSON.stringify(stores);
    expect(previewSnapshotReceiveSafety(stores)).toEqual({
      safe: false, blockers: [{ store: 'calves', recordId: '14', reason: 'PENDING_RECORD_SYNC' }],
    });
    expect(JSON.stringify(stores)).toBe(before);
  });

  it('blocks in-flight retry ownership even without the pending flag', () => {
    expect(previewSnapshotReceiveSafety({
      breedings: [{ id: 'b1', breedingSyncAttempt: { version: 1, record: {} } }],
    })).toEqual({
      safe: false, blockers: [{ store: 'breedings', recordId: 'b1', reason: 'RETRY_STATE_PRESENT' }],
    });
  });

  it('detects pending child actions and Free edits', () => {
    const result = previewSnapshotReceiveSafety({
      calvings: [{ id: 'c1', calvingSyncFreeEditPending: true }],
      activityRecords: [{ id: 'a1', activityRecordSyncDeletePending: true }],
    });
    expect(result.safe).toBe(false);
    if (!result.safe) expect(result.blockers.map(b => b.store)).toEqual(['calvings', 'activityRecords']);
  });

  it('allows acknowledged clean records without changing them', () => {
    const stores = { calves: [{ id: 2, calfNumber: '5755', cloudSyncPending: false, cloudUpdatedAt: '2026-12-01T00:00:00Z' }] };
    const before = JSON.stringify(stores);
    expect(previewSnapshotReceiveSafety(stores)).toEqual({ safe: true, blockers: [] });
    expect(JSON.stringify(stores)).toBe(before);
  });

  it('refuses invalid records instead of treating them as safe', () => {
    expect(previewSnapshotReceiveSafety({ calves: [{}] })).toEqual({
      safe: false, blockers: [{ store: 'calves', recordId: '<unknown>', reason: 'UNKNOWN_RECORD_ID' }],
    });
  });
});
