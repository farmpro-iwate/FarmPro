import { readJson, writeJson } from './jsonStore';
import type { SyncedFeedingRecord } from './feedingSyncStore';
import type { SyncedFeedInventoryRecord } from './feedInventorySyncStore';

export const feedingFile = 'feedings-sync.json';
export const inventoryFile = 'feed-inventory-sync.json';
export const journalFile = 'feeding-pair-redo.json';
export type FeedingPairSnapshot = { feedings: SyncedFeedingRecord[]; inventory: SyncedFeedInventoryRecord[] };

// All callers must hold the existing per-farm request lock. The journal is
// written first; its presence means the operation committed and must be redone.
// Both legacy files remain current for existing consumers and backup.
export async function recoverFeedingPair(): Promise<void> {
  const journal = await readJson<FeedingPairSnapshot | null>(journalFile, null);
  if (journal === null) return;
  if (!Array.isArray(journal.feedings) || !Array.isArray(journal.inventory)) {
    throw new Error('INVALID_FEEDING_PAIR_JOURNAL');
  }
  await writeJson(feedingFile, journal.feedings);
  await writeJson(inventoryFile, journal.inventory);
  await writeJson(journalFile, null);
}

export async function commitFeedingPair(snapshot: FeedingPairSnapshot): Promise<void> {
  await writeJson(journalFile, snapshot);
  await recoverFeedingPair();
}
