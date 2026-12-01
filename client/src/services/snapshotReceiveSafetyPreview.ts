/**
 * Read-only proposed safety gate for the transition between snapshot and
 * per-record synchronization. NOT connected to production restore or upload.
 *
 * A snapshot's payload equality does NOT prove that individual record-sync
 * acknowledgements have completed. Before a future full receive, inspect the
 * device-local rows, including retry metadata (not a normalized backup hash).
 */
export type SnapshotReceiveRecord = Readonly<Record<string, unknown>>;
export type SnapshotReceiveStores = Readonly<Record<string, readonly SnapshotReceiveRecord[]>>;
export type SnapshotReceiveCheck =
  | { safe: true; blockers: [] }
  | { safe: false; blockers: Array<{ store: string; recordId: string; reason: 'PENDING_RECORD_SYNC' | 'RETRY_STATE_PRESENT' | 'UNKNOWN_RECORD_ID' }> };

const retryPrefixes = [
  'animalSync', 'breedingSync', 'treatmentSync', 'blvSync',
  'activityRecordSync', 'feedingAlertActionSync', 'fatteningTransitionSync',
  'vaccineSync', 'expenseSync', 'masterSync', 'calvingSync',
] as const;

/** Fail closed for unresolved record-specific writes; do not infer identity from local IDs. */
export function previewSnapshotReceiveSafety(
  stores: SnapshotReceiveStores,
): SnapshotReceiveCheck {
  const blockers: Array<{store:string;recordId:string;reason:'PENDING_RECORD_SYNC'|'RETRY_STATE_PRESENT'|'UNKNOWN_RECORD_ID'}> = [];
  for (const [store, rows] of Object.entries(stores)) {
    for (const row of rows) {
      if (!row || typeof row !== 'object') {
        blockers.push({ store, recordId: '<invalid>', reason: 'UNKNOWN_RECORD_ID' });
        continue;
      }
      const recordId = typeof row.id === 'string' || typeof row.id === 'number'
        ? String(row.id)
        : '<unknown>';
      if (recordId === '<unknown>') {
        blockers.push({ store, recordId, reason: 'UNKNOWN_RECORD_ID' });
        continue;
      }
      const pending =
        row.cloudSyncPending === true ||
        row.calvingSyncFreeEditPending === true ||
        row.masterSyncFreeEditPending === true ||
        Object.entries(row).some(([name, value]) =>
          (name.endsWith('SyncPending') || name.endsWith('SyncDeletePending')) && value === true,
        );
      if (pending) {
        blockers.push({ store, recordId, reason: 'PENDING_RECORD_SYNC' });
        continue;
      }
      // This is intentionally conservative. Stale transport/retry metadata can
      // mean there is an unresolved in-flight mutation even if a flag was cleared.
      const retryState = Object.entries(row).some(([name, value]) =>
        retryPrefixes.some(prefix => name.startsWith(prefix)) &&
        /(?:Origin|Base|Attempt|DeletePending|Warning|Blocked)$/.test(name) &&
        value !== undefined && value !== null && value !== false && value !== '',
      );
      if (retryState) blockers.push({ store, recordId, reason: 'RETRY_STATE_PRESENT' });
    }
  }
  return blockers.length ? { safe: false, blockers } : { safe: true, blockers: [] };
}
