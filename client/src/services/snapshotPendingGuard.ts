import type { FarmProBackup } from '../storage/backup';

// Full snapshots cannot acknowledge outstanding individual mutations.
// Do not import another browser's pending queue or erase this browser's queue.
export function hasPendingSnapshotWrites(stores: FarmProBackup['stores']): boolean {
  for (const [name, rows] of Object.entries(stores)) {
    for (const row of rows) {
      if (name === 'feedings' && row.pairPending) return true;
      if (Object.entries(row).some(([field, value]) =>
        /Sync(?:FreeEdit|Delete)?Pending$/.test(field) && value === true)) return true;
      if (name === 'metadata' && String(row.id).startsWith('supply-linked-sync:')) return true;
      if (name === 'metadata' && row.id === 'supply-inventory-sync-v1' &&
          (!Array.isArray(row.pending) || row.pending.length > 0)) return true;
    }
  }
  return false;
}

export function assertNoPendingSnapshotWrites(stores: FarmProBackup['stores']): void {
  if (hasPendingSnapshotWrites(stores)) {
    throw new Error('未送信の個別記録があるため、全件同期を中止しました。記録は保持されています。');
  }
}
