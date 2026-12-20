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
  const startUser = getStoredAuthUser();
  const startFarmId = String(startUser?.farmId ?? '').trim();
  const startUserId = String(startUser?.id ?? '').trim();
  if (!startFarmId || !startUserId || !startUser?.active)
    throw new Error('バックアップ対象の農場とログイン状態を確認できません。');

  const database = await openFarmProDatabase();
  const sameOwner = () => {
    const user = getStoredAuthUser();
    return user?.active && String(user.farmId ?? '').trim() === startFarmId &&
      String(user.id ?? '').trim() === startUserId &&
      !window.localStorage.getItem(`farmpro.withdrawnFarm.${encodeURIComponent(startFarmId)}`);
  };
  if (!sameOwner()) throw new Error('読み取り中にログイン農場が変更されました。');
  // All stores share a single IndexedDB read transaction, preventing a
  // write in another tab from interleaving calves, calvings and histories.
  const storeEntries = await new Promise<[StoreName, StoredRecord[]][]>((resolve, reject) => {
    const transaction = database.transaction(FARM_PRO_STORE_NAMES, 'readonly');
    const requests = FARM_PRO_STORE_NAMES.map(storeName => [
      storeName, transaction.objectStore(storeName).getAll() as IDBRequest<StoredRecord[]>,
    ] as const);
    transaction.oncomplete = () => resolve(requests.map(([storeName, request]) =>
      [storeName, request.result]));
    transaction.onerror = () => reject(transaction.error ?? new Error('バックアップの読み取りに失敗しました。'));
    transaction.onabort = () => reject(transaction.error ?? new Error('バックアップの読み取りが中断されました。'));
  });
  if (!sameOwner()) throw new Error('読み取り中にログイン農場が変更されました。');

  const metadataRecords =
    storeEntries.find(([storeName]) => storeName === 'metadata')?.[1] ?? [];
  const farmSettingsRecord = metadataRecords.find(
    (record) =>
      typeof record.farmName === 'string' &&
      record.farmName.trim().length > 0,
  );

  const authUser = startUser;
  const authenticatedFarmId = startFarmId;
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
    stores: Object.fromEntries(storeEntries) as Record<
      StoreName,
      StoredRecord[]
    >,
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
