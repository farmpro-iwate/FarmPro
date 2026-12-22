import { createFarmProBackup, type FarmProBackup } from '../storage/backup';
import { FARM_PRO_STORE_NAMES, openFarmProDatabase, resolveFarmDatabaseName } from '../storage/db';
import type { StoredRecord } from '../storage/types';
import { getAuthToken, getStoredAuthUser } from './authClient';
import { withAnimalSync, withAnimalSyncRequest } from './animalRecordSyncSafety';
import {
  exactRepairStores, parseReviewedDeviceRepairPlan, repairSourceHash, planReviewedDeviceRepair,
  type ReviewedDeviceRepairPlan, type RepairCloud, type RepairChange,
} from './reviewedDeviceRepairPlan';

function owner(expectedFarm?: string) {
  const user = getStoredAuthUser(), token = getAuthToken();
  if (!user?.id || !user.farmId || user.active !== true || user.role !== 'owner' ||
      !['standard', 'pro'].includes(user.plan) || !token ||
      (expectedFarm && user.farmId !== expectedFarm)) throw new Error('ログイン中の農場管理者と同期契約を確認してください。');
  return { userId: user.id, farmId: user.farmId, plan: user.plan, token, dbName: resolveFarmDatabaseName(user.farmId) };
}
type Owner = ReturnType<typeof owner>;
function assertOwner(before: Owner) {
  const now = owner(before.farmId);
  if (now.userId !== before.userId || now.plan !== before.plan || now.token !== before.token || now.dbName !== before.dbName)
    throw new Error('ログインまたは農場情報が変わりました。操作を中止しました。');
}
export type ReviewedRepairPreview = {
  plan: ReviewedDeviceRepairPlan;
  before: FarmProBackup;
  changes: RepairChange[];
};

async function readCloud(path: string, expected: Owner): Promise<StoredRecord[]> {
  assertOwner(expected);
  return withAnimalSyncRequest(async signal => {
    const response = await fetch(path, {
      method: 'GET', headers: { Authorization: `Bearer ${expected.token}` }, cache: 'no-store', signal,
    });
    if (!response.ok) throw new Error('クラウドの最新原本を確認できません。');
    const result: unknown = await response.json();
    assertOwner(expected);
    if (!Array.isArray(result)) throw new Error('クラウドの原本形式が一致しません。');
    return result as StoredRecord[];
  });
}
async function prepare(plan: ReviewedDeviceRepairPlan, expected: Owner): Promise<ReviewedRepairPreview> {
  assertOwner(expected);
  const before = await createFarmProBackup(__APP_VERSION__);
  assertOwner(expected);
  if (before.farm?.id !== plan.farmId) throw new Error('バックアップの農場が一致しません。変更していません。');
  const currentHash = await repairSourceHash(before.stores, plan.format);
  assertOwner(expected);
  if (currentHash !== plan.sourceSha256) {
    const stores = before.stores;
    throw new Error('端末の記録が照合ファイルの保存時点と異なります。変更していません。' +
      '別の保存領域（例：ホーム画面アプリとSafari）を開いていないか、先に確認してください。' +
      '現在の件数：牛' + stores.cattle.length + '、子牛' + stores.calves.length + '、マスター' + stores.masters.length +
      '、治療' + stores.treatments.length + '、ワクチン' + stores.vaccines.length + '、飼料在庫' + stores.feedInventory.length + '、経費' + stores.expenses.length + '。' +
      'バックアップを保存したFarmProの「バックアップ」から整理画面を開き、同じ照合ファイルを選択してください。' +
      '同じ画面で記録が実際に更新された場合だけ最新バックアップを保存してください。');
  }
  const cloud: RepairCloud = { calves: [], masters: [], feedInventory: [] };
  if (plan.actions.some(a => a.kind === 'calf')) cloud.calves = await readCloud('/api/calves/record-sync', expected);
  if (plan.actions.some(a => a.kind === 'master')) cloud.masters = await readCloud('/api/masters/record-sync', expected);
  if (plan.actions.some(a => a.kind === 'feed')) cloud.feedInventory = await readCloud('/api/feed-inventory/record-sync', expected);
  assertOwner(expected);
  return { plan, before, changes: planReviewedDeviceRepair(before.stores, plan, cloud) };
}

export async function previewReviewedDeviceRepair(raw: string): Promise<ReviewedRepairPreview> {
  const plan = parseReviewedDeviceRepairPlan(raw);
  const expected = owner(plan.farmId);
  return prepare(plan, expected);
}

function archivePrefix(expected: Owner) {
  return `farmpro.beforeReviewedDeviceRepair.${encodeURIComponent(expected.farmId)}.${encodeURIComponent(expected.userId)}.`;
}
async function archiveBeforeRepair(preview: ReviewedRepairPreview, expected: Owner) {
  assertOwner(expected);
  // The v2 instruction hash may match multiple exact snapshots differing only
  // in harmless settings timestamps. Archive separately under the exact hash.
  const exactHash = await repairSourceHash(preview.before.stores);
  assertOwner(expected);
  const prefix = archivePrefix(expected), key = prefix + exactHash;
  const raw = JSON.stringify(preview.before);
  let existing = window.localStorage.getItem(key);
  if (existing === null) {
    window.localStorage.setItem(key, raw);
    existing = window.localStorage.getItem(key);
    if (existing !== raw) throw new Error('端末の退避データを確認できません。整理は中止しました。');
  } else {
    const backup = JSON.parse(existing) as FarmProBackup;
    if (backup.farm?.id !== expected.farmId || exactRepairStores(backup.stores) !== exactRepairStores(preview.before.stores))
      throw new Error('以前の退避データと一致しないため、整理を中止しました。');
  }
  window.localStorage.setItem(prefix + 'latest', key);
  if (window.localStorage.getItem(prefix + 'latest') !== key) throw new Error('退避データの確認に失敗しました。');
  assertOwner(expected);
}

export function getBeforeReviewedDeviceRepairBackup(): FarmProBackup | null {
  const expected = owner();
  const prefix = archivePrefix(expected), key = window.localStorage.getItem(prefix + 'latest');
  if (!key || !key.startsWith(prefix) || !/^[0-9a-f]{64}$/.test(key.slice(prefix.length))) return null;
  const raw = window.localStorage.getItem(key);
  if (!raw) return null;
  const backup = JSON.parse(raw) as FarmProBackup;
  if (backup.format !== 'farmpro-backup' || backup.farm?.id !== expected.farmId) throw new Error('退避データの農場が一致しません。');
  return backup;
}

/** Commit only the reviewed local rows. All business stores are included in the
 * same read/write transaction so a changed reference/stale preview aborts. */
async function commitLocal(preview: ReviewedRepairPreview, expected: Owner): Promise<void> {
  const db = await openFarmProDatabase();
  assertOwner(expected);
  if (db.name !== expected.dbName) throw new Error('端末の農場データベースが一致しません。');
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(FARM_PRO_STORE_NAMES, 'readwrite');
    const current = {} as FarmProBackup['stores'];
    let remaining = FARM_PRO_STORE_NAMES.length, failure: unknown;
    function abort(error: unknown) { failure = error; try { tx.abort(); } catch { /* already aborted */ } }
    tx.onabort = () => reject(failure ?? tx.error ?? new Error('端末記録の整理を中止しました。'));
    tx.onerror = () => { failure ??= tx.error; };
    // Completion means the transaction was committed to this originally scoped
    // database; do not turn a committed result into a false "not changed".
    tx.oncomplete = () => resolve();
    for (const name of FARM_PRO_STORE_NAMES) {
      const read = tx.objectStore(name).getAll();
      read.onsuccess = () => {
        current[name] = read.result as StoredRecord[];
        if (--remaining !== 0) return;
        try {
          assertOwner(expected);
          if (exactRepairStores(current) !== exactRepairStores(preview.before.stores))
            throw new Error('確認後に端末の記録が変わりました。整理を中止しました。');
          for (const change of preview.changes) {
            assertOwner(expected);
            const store = tx.objectStore(change.store);
            const write = change.after ? store.put(change.after) : store.delete(change.before.id);
            write.onsuccess = () => { try { assertOwner(expected); } catch (error) { abort(error); } };
          }
        } catch (error) { abort(error); }
      };
    }
  });
}

/** Explicit confirmation and a second live read are mandatory. Never call a
 * normal delete/save API, record-sync PUT/DELETE, or whole-snapshot restore. */
export async function applyReviewedDeviceRepair(raw: string, confirmed: boolean): Promise<number> {
  if (confirmed !== true) throw new Error('整理の実行には確認が必要です。');
  const plan = parseReviewedDeviceRepairPlan(raw);
  const expected = owner(plan.farmId);
  return withAnimalSync('calves', async () => {
    assertOwner(expected);
    const preview = await prepare(plan, expected);
    // Durable, independently readable pre-repair backup is mandatory. Any
    // quota/serialization/readback error prevents the transaction.
    await archiveBeforeRepair(preview, expected);
    await commitLocal(preview, expected);
    return plan.actions.length;
  });
}
