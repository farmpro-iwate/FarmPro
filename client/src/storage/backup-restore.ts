import { FARM_PRO_STORE_NAMES, openFarmProDatabase } from './db';
import { getStoredAuthUser } from '../services/authClient';
import { assertNoPendingSnapshotWrites } from '../services/snapshotPendingGuard';
import { assertLinkedFeedingSnapshot, assertLinkedFeedingReplacement } from '../services/linkedFeedingSnapshotGuard';
import type { FarmProBackup } from './backup';
import type { StoredRecord } from './types';

/** Replace all stores as one IndexedDB transaction, or leave every store unchanged. */
export async function restoreFarmProBackup(backup: FarmProBackup, assertCurrentStores?: (stores: FarmProBackup['stores']) => void): Promise<void> {
  // Validate the entire payload before opening a write transaction.
  for (const storeName of FARM_PRO_STORE_NAMES) {
    const records = backup.stores[storeName] as StoredRecord[] | undefined;
    if (!Array.isArray(records) || records.some((record) =>
      !record || (typeof record.id !== 'string' && typeof record.id !== 'number'))) {
      throw new Error(`${storeName} のバックアップデータが正しくありません。`);
    }
  }

  // IndexedDB put() silently overwrites rows sharing a primary key. Reject
  // malformed backups before opening a write transaction so no original is lost.
  // Do not deduplicate by calvingId: historical duplicate originals must remain
  // recoverable until an explicit, reviewed reconciliation.
  for (const storeName of FARM_PRO_STORE_NAMES) {
    const ids = new Set<string>();
    for (const record of backup.stores[storeName] as StoredRecord[]) {
      const key = `${typeof record.id}:${String(record.id)}`;
      if (ids.has(key)) {
        throw new Error(`${storeName} に同じ保存IDの記録が複数あります。原本を保護するため復元を中止しました。`);
      }
      ids.add(key);
    }
  }

  assertLinkedFeedingSnapshot(backup.stores);

  // Explicit farm identities from recent backups must never be restored
  // into another user's farm. Old 'local-farm'/absent IDs have no verified
  // owner, so preserve their existing manual legacy import behavior.
  const currentUser = getStoredAuthUser();
  const currentFarmId = String(currentUser?.farmId || '').trim();
  const currentUserId = String(currentUser?.id || '').trim();
  const backupFarmId = String(backup.farm?.id || '').trim();
  if (!currentFarmId || !currentUserId || !currentUser?.active) {
    throw new Error('復元先の農場とログイン状態を確認できません。');
  }
  if (backupFarmId && backupFarmId !== 'local-farm' && backupFarmId !== currentFarmId) {
    throw new Error('別の農場のバックアップは復元できません。農場を確認してください。');
  }
  const verifyOwner = () => {
    const user = getStoredAuthUser();
    if (!user?.active || String(user.farmId || '').trim() !== currentFarmId ||
        String(user.id || '').trim() !== currentUserId ||
        window.localStorage.getItem(`farmpro.withdrawnFarm.${encodeURIComponent(currentFarmId)}`)) {
      throw new Error('復元中にログイン農場が変更されました。現在のデータを保持してください。');
    }
  };
  verifyOwner();

  const database = await openFarmProDatabase();
  verifyOwner();
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(FARM_PRO_STORE_NAMES, 'readwrite');
    const fail = (message: string) => {
      transaction.abort();
      reject(new Error(message));
    };
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error('復元に失敗しました。既存データは保持されます。'));
    transaction.onabort = () => reject(transaction.error ?? new Error('復元を中止しました。既存データは保持されます。'));

    const replaceStores = () => {
      try {
        verifyOwner();
        for (const storeName of FARM_PRO_STORE_NAMES) {
          const store = transaction.objectStore(storeName);
          store.clear();
          const now = new Date().toISOString();
          for (const record of backup.stores[storeName] as StoredRecord[]) {
            const restored = { ...record };
            // A restored row is not a new formal save by this browser, even
            // when the backup came from this same browser and farm.
            if (storeName === 'calves' || storeName === 'cattle') delete restored.animalSyncOrigin;
            if (storeName === 'expenses') delete restored.expenseRetryOrigin;
            if (storeName === 'calvings') delete restored.calvingPortableSyncOwner;
            // Restored inventory outboxes must not inherit the original device's send authorization.
            if (storeName === 'metadata' && (String(record.id).startsWith('supply-linked-sync:') ||
                (record.id === 'supply-inventory-sync-v1' && (!Array.isArray(record.pending) || record.pending.length > 0)))) {
              delete restored.ownerId;
            }
            if (storeName === 'treatments') delete restored.treatmentSyncOrigin;
            if (storeName === 'feedings') delete restored.pairRetryOrigin;
            if (storeName === 'breedings') delete restored.breedingSyncOrigin;
            if (storeName === 'blvTests') delete restored.blvSyncOrigin;
            if (storeName === 'feedingAlertActions') delete restored.feedingAlertActionSyncOrigin;
            if (storeName === 'fatteningTransitions') delete restored.fatteningTransitionSyncOrigin;
            if (storeName === 'activityRecords') delete restored.activityRecordSyncOrigin;
            store.put({
              ...restored,
              createdAt: record.createdAt ?? now,
              updatedAt: record.updatedAt ?? now,
            });
          }
        }
      } catch {
        fail('復元処理に失敗しました。変更は取り消されます。');
      }
    };

    const checkInventoryThenReplace = () => {
      if (backup.schemaVersion !== 3) { replaceStores(); return; }
      const request = transaction.objectStore('supplyInventory').count();
      request.onsuccess = () => {
        if (request.result > 0) {
          fail('現在の医薬品・受精卵在庫を消さないため、旧バックアップの復元を中止しました。');
          return;
        }
        replaceStores();
      };
      // A failed count automatically aborts the transaction.
    };
    const checkVersionThenReplace = () => {
    if (backup.schemaVersion < 5) {
      // Older backups cannot represent these records. Never clear new work
      // while restoring a previously supported backup or cloud snapshot.
      const request = transaction.objectStore('activityRecords').count();
      request.onsuccess = () => {
        if (request.result > 0) {
          fail('現在の農場作業・個体の記録を消さないため、旧バックアップの復元を中止しました。');
          return;
        }
        checkInventoryThenReplace();
      };
    } else {
      checkInventoryThenReplace();
    }
    };
    const protectPending = currentUser.plan === 'standard' || currentUser.plan === 'pro';

    const current = {} as FarmProBackup['stores'];
    let remaining = FARM_PRO_STORE_NAMES.length;
    for (const name of FARM_PRO_STORE_NAMES) {
      const request = transaction.objectStore(name).getAll();
      request.onsuccess = () => {
        current[name] = request.result as StoredRecord[];
        if (--remaining !== 0) return;
        try {
          verifyOwner();
          if (protectPending) assertNoPendingSnapshotWrites(current);
          assertLinkedFeedingReplacement(current,backup.stores);
          assertCurrentStores?.(current);
          checkVersionThenReplace();
        }
        catch (error) { fail(error instanceof Error ? error.message : String(error)); }
      };
    }
  });
}
