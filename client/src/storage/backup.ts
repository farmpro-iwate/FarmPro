import { getStoredAuthUser } from '../services/authClient';
import { FARM_PRO_DB_VERSION, FARM_PRO_STORE_NAMES, openFarmProDatabase } from './db';
import type { StoredRecord, StoreName } from './types';

export interface FarmProBackup {
  format: 'farmpro-backup';
  schemaVersion: number;
  appVersion: string;
  exportedAt: string;
  farm?: {
    id: string;
    name: string;
  };
  stores: Record<StoreName, StoredRecord[]>;
}

export async function createFarmProBackup(
  appVersion: string,
): Promise<FarmProBackup> {
  // One transaction gives all ledgers and their sync metadata the same
  // read boundary, including a sale and its linked expenses.
  const authUser = getStoredAuthUser();
  const identity = (user: ReturnType<typeof getStoredAuthUser>) =>
    JSON.stringify([user?.farmId ?? null, user?.id ?? null, user?.active ?? null]);
  const assertOwner = () => {
    if (identity(getStoredAuthUser()) !== identity(authUser)) {
      throw new Error('バックアップ中にログイン農場が変わりました。保存を中止しました。');
    }
  };
  const db = await openFarmProDatabase();
  assertOwner();
  const stores = await new Promise<FarmProBackup['stores']>((resolve, reject) => {
    const tx = db.transaction(FARM_PRO_STORE_NAMES, 'readonly');
    const result = {} as FarmProBackup['stores'];
    tx.oncomplete = () => {
      try { assertOwner(); resolve(result); } catch (error) { reject(error); }
    };
    tx.onabort = () => reject(tx.error ?? new Error('バックアップの読み取りを中止しました。'));
    tx.onerror = () => reject(tx.error ?? new Error('バックアップを読み取れませんでした。'));
    for (const name of FARM_PRO_STORE_NAMES) {
      const request = tx.objectStore(name).getAll();
      request.onsuccess = () => { result[name] = request.result as StoredRecord[]; };
    }
  });
  assertOwner();

  const metadataRecords = stores.metadata;
  const farmSettingsRecord = metadataRecords.find(
    (record) =>
      typeof record.farmName === 'string' &&
      record.farmName.trim().length > 0,
  );

  const authenticatedFarmId = String(authUser?.farmId || '').trim();
  const farmName =
    typeof farmSettingsRecord?.farmName === 'string'
      ? farmSettingsRecord.farmName.trim()
      : String(authUser?.farmName || '').trim();

  const farm = authenticatedFarmId
    ? {
        id: authenticatedFarmId,
        name: farmName,
      }
    : farmName
      ? {
          id: 'local-farm',
          name: farmName,
        }
      : undefined;

  return {
    format: 'farmpro-backup',
    schemaVersion: FARM_PRO_DB_VERSION,
    appVersion,
    exportedAt: new Date().toISOString(),
    farm,
    stores,
  };
}

export function serializeFarmProBackup(backup: FarmProBackup): string {
  return JSON.stringify(backup, null, 2);
}

function createBackupFileName(exportedAt: string): string {
  const safeDate = exportedAt
    .replace(/:/g, '-')
    .replace(/\.\d{3}Z$/, 'Z');

  return `farmpro-backup-${safeDate}.json`;
}

export function downloadFarmProBackup(backup: FarmProBackup): void {
  const json = serializeFarmProBackup(backup);
  const blob = new Blob([json], {
    type: 'application/json;charset=utf-8',
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');

  link.href = url;
  link.download = createBackupFileName(backup.exportedAt);
  document.body.appendChild(link);
  link.click();
  link.remove();

  URL.revokeObjectURL(url);
}
