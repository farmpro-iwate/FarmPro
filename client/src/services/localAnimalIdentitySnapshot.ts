/**
 * Issue #947: opt-in, farm-scoped, read-only identity acquisition.
 *
 * Not connected to the UI. Does not use the normal IndexedDB opener, which
 * may create / upgrade the database. No network, export, data writes or logs.
 */
import { getStoredAuthUser } from './authClient';
import { getCurrentFarmProPlanId } from '../plans/current-plan';
import { getFarmProPlan } from '../plans/policy';
import { FARM_PRO_DB_NAME } from '../storage/db';
import { isLegacyDbClaimValidForFarm } from '../storage/legacyDbOwnership';
import type { StoredRecord } from '../storage/types';
import { prepareAnimalIdentitySnapshot, type SnapshotPreparation } from './animalSnapshotPreparation';
import { auditDuplicateCalfLinks, LINK_STORES, type DuplicateCalfLinkReport } from './duplicateCalfLinkAudit';

function currentFarmDatabaseName(farmId: string): string {
  return isLegacyDbClaimValidForFarm(farmId)
    ? FARM_PRO_DB_NAME
    : `${FARM_PRO_DB_NAME}-farm-${encodeURIComponent(farmId)}`;
}

function openExistingDatabase(name: string): Promise<IDBDatabase> {
  if (typeof window === 'undefined' || !window.indexedDB) {
    return Promise.reject(new Error('この端末では個体情報を読み取れません。'));
  }
  return new Promise((resolve, reject) => {
    const request = window.indexedDB.open(name);
    // Missing DBs cause an implicit creation; abort before any schema is made.
    request.onupgradeneeded = () => request.transaction?.abort();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error('既存の農場データベースが見つかりません。'));
    request.onblocked = () => reject(new Error('他の画面がデータベースを使用中です。'));
  });
}

function readOriginalAnimalRows(db: IDBDatabase): Promise<{
  calves: StoredRecord[]; cattle: StoredRecord[];
}> {
  if (!db.objectStoreNames.contains('calves') || !db.objectStoreNames.contains('cattle')) {
    return Promise.reject(new Error('牛台帳または子牛台帳の保存領域がありません。'));
  }
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['calves', 'cattle'], 'readonly');
    const calves = tx.objectStore('calves').getAll() as IDBRequest<StoredRecord[]>;
    const cattle = tx.objectStore('cattle').getAll() as IDBRequest<StoredRecord[]>;
    tx.oncomplete = () => resolve({ calves: calves.result, cattle: cattle.result });
    tx.onerror = () => reject(tx.error ?? new Error('個体情報の取得に失敗しました。'));
    tx.onabort = () => reject(tx.error ?? new Error('個体情報の取得が中断されました。'));
  });
}

/** Every invocation is explicit; no caller exists in the production UI. */
export async function readLocalAnimalIdentitySnapshot(
  source: 'pc' | 'phone',
): Promise<SnapshotPreparation> {
  if (source !== 'pc' && source !== 'phone')
    throw new Error('取得元はPCまたはスマホを指定してください。');
  const initial = getStoredAuthUser();
  const farmId = String(initial?.farmId ?? '').trim();
  const userId = String(initial?.id ?? '').trim();
  if (!farmId || !userId || !initial?.active)
    throw new Error('農場とログイン状態を確認できません。');
  if (window.localStorage.getItem(`farmpro.withdrawnFarm.${encodeURIComponent(farmId)}`))
    throw new Error('退会済みの農場データは参照できません。');

  const dbName = currentFarmDatabaseName(farmId);
  const db = await openExistingDatabase(dbName);
  try {
    const before = getStoredAuthUser();
    if (before?.farmId !== farmId || before?.id !== userId || !before.active ||
        currentFarmDatabaseName(farmId) !== dbName)
      throw new Error('読み取り中に農場のログイン情報が変わりました。');

    const rows = await readOriginalAnimalRows(db);
    const after = getStoredAuthUser();
    if (after?.farmId !== farmId || after?.id !== userId || !after.active ||
        currentFarmDatabaseName(farmId) !== dbName)
      throw new Error('読み取り中に農場のログイン情報が変わりました。');
    return prepareAnimalIdentitySnapshot(farmId, source, rows.calves, rows.cattle);
  } finally {
    db.close();
  }
}

/**
 * Explicit operator action only. All records come from one farm-scoped,
 * read-only transaction. No write, cloud pull, export, or duplicate cleanup.
 * Never exposes internal IDs or the underlying related rows to the caller.
 */
export async function readLocalDuplicateCalfLinkReport(
  source: 'pc' | 'phone',
): Promise<DuplicateCalfLinkReport> {
  if (source !== 'pc' && source !== 'phone')
    throw new Error('取得元はPCまたはスマホを指定してください。');
  const initial = getStoredAuthUser();
  const farmId = String(initial?.farmId ?? '').trim();
  const userId = String(initial?.id ?? '').trim();
  if (!farmId || !userId || !initial?.active)
    throw new Error('農場とログイン状態を確認できません。');
  if (window.localStorage.getItem(`farmpro.withdrawnFarm.${encodeURIComponent(farmId)}`))
    throw new Error('退会済みの農場データは参照できません。');

  const dbName = currentFarmDatabaseName(farmId);
  const initialPlan = getCurrentFarmProPlanId();
  const cloudSyncEnabled = getFarmProPlan(initialPlan).multiDeviceSync;
  const assertOwner = () => {
    const user = getStoredAuthUser();
    if (!user?.active || user.farmId !== farmId || user.id !== userId ||
        currentFarmDatabaseName(farmId) !== dbName ||
        getCurrentFarmProPlanId() !== initialPlan ||
        window.localStorage.getItem(`farmpro.withdrawnFarm.${encodeURIComponent(farmId)}`))
      throw new Error('読み取り中に農場のログイン情報が変わりました。');
  };
  const db = await openExistingDatabase(dbName);
  try {
    assertOwner();
    const stores = ['calves', 'calvings', ...LINK_STORES] as const;
    if (!stores.every(name => db.objectStoreNames.contains(name)))
      throw new Error('関連履歴の保存領域が不足しています。');
    const rows = await new Promise<Record<string, StoredRecord[]>>((resolve, reject) => {
      const tx = db.transaction([...stores], 'readonly');
      const requests = Object.fromEntries(stores.map(name =>
        [name, tx.objectStore(name).getAll() as IDBRequest<StoredRecord[]>]
      )) as Record<string, IDBRequest<StoredRecord[]>>;
      tx.oncomplete = () => resolve(Object.fromEntries(stores.map(name => [name, requests[name].result])));
      tx.onerror = () => reject(tx.error ?? new Error('履歴の読み取りに失敗しました。'));
      tx.onabort = () => reject(tx.error ?? new Error('履歴の読み取りが中断されました。'));
    });
    assertOwner();
    const originals = prepareAnimalIdentitySnapshot(farmId, source, rows.calves, []);
    // Keep original timestamps/status in a local-only, allowlisted projection.
    // Never send the original records, notes, numeric IDs, or amounts to the UI.
    const calvesWithEvidence = originals.snapshot.calves.map((calf, index) => ({
      ...calf,
      createdAt: rows.calves[index].createdAt,
      updatedAt: rows.calves[index].updatedAt,
      deletedAt: rows.calves[index].deletedAt,
      cloudSyncPending: rows.calves[index].cloudSyncPending,
    }));
    // Project each history row to association evidence only. No medical detail,
    // notes, payments, amounts or other history fields reach audit/report.
    const related = Object.fromEntries(LINK_STORES.map(store => [
      store, rows[store].map(row => ({
        calfId: row.calfId,
        targetCalfId: row.targetCalfId,
        animalId: row.animalId,
        animalKind: row.animalKind,
        animalType: row.animalType,
        targetType: row.targetType,
        calvingId: row.calvingId,
      })),
    ]));
    const calvings = rows.calvings.map(row => ({ id: row.id, calfId: row.calfId }));
    return auditDuplicateCalfLinks(calvesWithEvidence, calvings, related, cloudSyncEnabled);
  } finally {
    db.close();
  }
}
