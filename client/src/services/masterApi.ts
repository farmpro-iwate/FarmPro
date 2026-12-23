import {
  deleteRecord,
  getAllRecords,
  getRecordById,
  saveRecord,
} from '../storage/repository';
import { getFarmProPlan } from '../plans/policy';
import { getCurrentFarmProPlanId } from '../plans/current-plan';
import { openFarmProDatabase } from '../storage/db';
import { getAuthToken, getStoredAuthUser } from './authClient';
import { Master, MasterCategory, MasterInput } from '../types/master';
import {
  deleteMasterRecordFromSyncStore,
  fetchSyncedMasterRecords,
  createMissingMasterInSyncStore,
  pushMasterRecordToSyncStore,
  toSyncedMasterRecord,
  type SyncedMasterRecord,
} from './masterRecordSyncApi';

import { parseFeedBarcode } from '../utils/feedBarcode';
import { createMasterReceiveIdAllocator } from './masterReceiveIdAllocator';

const STORE_NAME = 'masters' as const;

type StoredMaster = Master & {
  syncId?: string;
  cloudUpdatedAt?: string;
  masterSyncFreeEditPending?: true;
  masterSyncPending?: true;
};

export type MasterRecoveryCandidate = {
  id: number; syncId: string; category: MasterCategory; name: string; signature: string;
};

export type MasterSyncReview = {
  candidates: MasterRecoveryCandidate[];
  held: number;
  error?: string;
};
const emptyReview = (): MasterSyncReview => ({ candidates: [], held: 0 });

export type MasterMigrationPreview = {
  unregistered: number;
  matched: number;
  conflicts: number;
};

export type MasterMigrationResult = {
  migrated: number;
  preview: MasterMigrationPreview;
};

function shouldUseCloudSync() {
  return getFarmProPlan(getCurrentFarmProPlanId()).multiDeviceSync;
}

function masterKey(master: Pick<Master, 'category' | 'name'>) {
  return `${master.category}:${master.name.trim().toLocaleLowerCase()}`;
}

function isCloudNewer(local: StoredMaster, cloud: SyncedMasterRecord) {
  const localUpdatedAt = String(local.updatedAt || '');
  const cloudUpdatedAt = String(cloud.updatedAt || cloud.cloudUpdatedAt || '');
  return !localUpdatedAt || !cloudUpdatedAt || cloudUpdatedAt >= localUpdatedAt;
}

function protectedMaster(master?: StoredMaster) {
  return Boolean(master?.masterSyncFreeEditPending || master?.masterSyncPending);
}

function nextLocalId(masters: StoredMaster[]) {
  return masters.reduce((max, master) => Math.max(max, Number(master.id) || 0), 0) + 1;
}

function masterSyncContext(): string {
  const user = getStoredAuthUser();
  return JSON.stringify([getCurrentFarmProPlanId(), getAuthToken(), user?.farmId, user?.id]);
}

function comparableMasterValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(comparableMasterValue);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))
    .map(([key, entry]) => [key, comparableMasterValue(entry)]));
}

function sameMasterValue(left: unknown, right: unknown): boolean {
  return JSON.stringify(comparableMasterValue(left)) === JSON.stringify(comparableMasterValue(right));
}

/** The original and the Free edit marker must still match when a read/ACK is applied. */
async function changeMatchingMaster(context: string, id: number, original: StoredMaster | undefined,
  next: StoredMaster | undefined, allowProtectedEdit = false): Promise<boolean> {
  if (masterSyncContext() !== context) return false;
  const db = await openFarmProDatabase();
  if (masterSyncContext() !== context) return false;
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite'); const store = tx.objectStore(STORE_NAME);
    let applied = false;
    tx.oncomplete = () => resolve(applied);
    tx.onabort = () => reject(tx.error ?? new Error('マスターの同期結果を保存できませんでした。'));
    const read = store.get(id);
    read.onsuccess = () => {
      const current = read.result as StoredMaster | undefined;
      if (masterSyncContext() !== context || !sameMasterValue(current, original) ||
          (!allowProtectedEdit && protectedMaster(current))) return;
      const apply = () => {
        if (masterSyncContext() !== context) return;
        if (next) store.put(next); else store.delete(id);
        applied = true;
      };
      // An explicit JAN assignment is checked atomically against the farm's current
      // local rows. Existing legacy records and unrelated edits are not rewritten.
      if (allowProtectedEdit && next?.category === 'feed' && next.barcode &&
          next.barcode !== original?.barcode) {
        const all = store.getAll();
        all.onsuccess = () => {
          const barcode = parseFeedBarcode(next.barcode);
          if (!barcode || (all.result as StoredMaster[]).some(row => row.id !== id &&
              row.category === 'feed' && (parseFeedBarcode(row.barcode) === barcode ||
                masterKey(row) === masterKey(next)))) return;
          apply();
        };
        return;
      }
      const target = next ?? original;
      if (!allowProtectedEdit && target) {
        // Check other rows in the same write transaction, not just the pull snapshot.
        const all = store.getAll();
        all.onsuccess = () => {
          const syncId = String(target.syncId || '').trim();
          if ((all.result as StoredMaster[]).some(row => row.id !== id &&
            ((syncId && String(row.syncId || '').trim() === syncId) ||
              masterKey(row) === masterKey(target)))) return;
          apply();
        };
        return;
      }
      apply();
    };
  });
}

async function acknowledgeMaster(master: StoredMaster, synced: SyncedMasterRecord, context: string): Promise<void> {
  const wire = toSyncedMasterRecord(master);
  if (!synced || synced.id !== wire.id || synced.deletedAt || !Number.isFinite(Date.parse(synced.cloudUpdatedAt ?? '')) ||
      Object.entries(wire).some(([key, value]) => key !== 'cloudUpdatedAt' &&
        !sameMasterValue(value, (synced as unknown as Record<string, unknown>)[key]))) {
    throw new Error('マスターの保存結果を確認できません。端末の編集内容を保持しています。');
  }
  const { masterSyncFreeEditPending: _localEdit, masterSyncPending: _pendingEdit, ...content } = master;
  const acknowledged: StoredMaster = { ...content, syncId: synced.id, cloudUpdatedAt: synced.cloudUpdatedAt };
  if (!await changeMatchingMaster(context, master.id, master, acknowledged, true)) {
    throw new Error('端末の情報が変わったため、古いマスターの保存結果は反映していません。');
  }
}

async function syncSavedMaster(master: StoredMaster, context: string, cloudEnabled: boolean) {
  if (!cloudEnabled || masterSyncContext() !== context) return;

  try {
    const synced = await pushMasterRecordToSyncStore(master);
    await acknowledgeMaster(master, synced, context);
  } catch (error) {
    console.warn('マスターは端末内に保存しましたが、クラウド同期に失敗しました。', error);
  }
}

async function pullMasterRecordsFromCloud() {
  if (!shouldUseCloudSync()) return null;

  const context = masterSyncContext();
  try {
    const [cloudRecords, initialRows] = await Promise.all([
      fetchSyncedMasterRecords(),
      getAllRecords<StoredMaster>(STORE_NAME),
    ]);
    if (masterSyncContext() !== context) throw new Error('ログインまたは農場が変わりました。');
    validateCloudMasters(cloudRecords);
    let localRecords = initialRows.slice();
    const allocate = createMasterReceiveIdAllocator(localRecords.map(row => row.id));
    const remember = (id: number, row?: StoredMaster) => {
      localRecords = localRecords.filter(record => record.id !== id);
      if (row) localRecords.push(row);
    };
    const cloudIdCounts = new Map<string, number>();
    for (const cloud of cloudRecords) {
      const cloudId = String(cloud.id || '');
      cloudIdCounts.set(cloudId, (cloudIdCounts.get(cloudId) ?? 0) + 1);
    }

    for (const cloud of cloudRecords) {
      const cloudId = String(cloud.id || '');
      if (!cloudId || cloudIdCounts.get(cloudId) !== 1) continue;
      const exact = localRecords.filter(row => String(row.syncId || '').trim() === cloudId);
      const byKey = localRecords.filter(row => masterKey(row) === masterKey(cloud));
      // An ambiguous match cannot safely select, relabel, or delete an existing row.
      if (exact.length > 1 || byKey.length > 1) continue;
      const local = exact[0] ?? byKey[0];
      if (local && ((local.syncId && String(local.syncId).trim() !== cloudId) ||
          byKey.some(row => row.id !== local.id))) continue;
      if (protectedMaster(local)) continue;

      if (cloud.deletedAt) {
        if (!local) continue;
        if (String(cloud.deletedAt) < String(local.updatedAt || '')) continue;
        if (await changeMatchingMaster(context, local.id, local, undefined)) remember(local.id);
        continue;
      }

      if (local && !isCloudNewer(local, cloud)) {
        if (!local.syncId) {
          const adopted: StoredMaster = {
            ...local,
            syncId: cloud.id,
            cloudUpdatedAt: cloud.cloudUpdatedAt,
          };
          if (await changeMatchingMaster(context, local.id, local, adopted)) remember(local.id, adopted);
        }
        continue;
      }

      const id = local?.id ?? allocate(cloud.legacyId);

      const merged: StoredMaster = {
        ...local,
        id,
        category: cloud.category,
        name: cloud.name,
        code: cloud.code,
        ...(cloud.barcode !== undefined ? { barcode: cloud.barcode } : {}),
        earTag: cloud.earTag,
        note: cloud.note,
        meatWithdrawalDays: cloud.meatWithdrawalDays,
        milkWithdrawalHours: cloud.milkWithdrawalHours,
        withdrawalNote: cloud.withdrawalNote,
        autoCalculateWithdrawal: cloud.autoCalculateWithdrawal,
        active: cloud.active,
        createdAt: cloud.createdAt || local?.createdAt || new Date().toISOString(),
        updatedAt: cloud.updatedAt || cloud.cloudUpdatedAt || new Date().toISOString(),
        syncId: cloud.id,
        cloudUpdatedAt: cloud.cloudUpdatedAt,
      };

      if (!sameMasterValue(local, merged) && await changeMatchingMaster(context, id, local, merged)) remember(id, merged);
    }
    if (masterSyncContext() !== context) throw new Error('ログインまたは農場が変わりました。');
    return cloudRecords;
  } catch (error) {
    console.warn('マスターのクラウド読込に失敗したため、端末内データを使用します。', error);
    throw error;
  }
}

const masterCategories = new Set<MasterCategory>(['sire','feed','medicine','partner','veterinarian','inseminator','expenseCategory','disease','treatmentProcedure']);
function validateCloudMasters(rows: SyncedMasterRecord[]): void {
  if (!Array.isArray(rows) || rows.some(row => !row || typeof row.id !== 'string' || !row.id.trim() ||
      !masterCategories.has(row.category) || typeof row.name !== 'string' || !row.name.trim() ||
      typeof row.active !== 'boolean')) throw new Error('マスターのクラウドデータを確認できません。');
}

/** An acknowledged, unique local row absent from both remote identity and name
 * is a candidate for review, never an automatic upload. Preserve all others. */
function reviewMissingMasters(local: StoredMaster[], cloud: SyncedMasterRecord[]): MasterSyncReview {
  validateCloudMasters(cloud);
  const review = emptyReview();
  for (const row of local) {
    const syncId = String(row.syncId || '').trim();
    const key = masterKey(row);
    const exact = cloud.filter(remote => remote.id === syncId);
    const byKey = cloud.filter(remote => masterKey(remote) === key);
    const duplicate = local.some(other => other.id !== row.id &&
      ((syncId && String(other.syncId || '').trim() === syncId) || masterKey(other) === key));
    if (duplicate || protectedMaster(row) || exact.length > 1 || byKey.length > 1 ||
        (exact.length === 1 && (exact[0].deletedAt || byKey.some(remote => remote.id !== syncId))) ||
        (!exact.length && byKey.length)) {
      review.held++;
      continue;
    }
    if (exact.length) continue;
    if (!syncId || row.active !== true || !Number.isFinite(Date.parse(row.cloudUpdatedAt ?? ''))) {
      review.held++;
      continue;
    }
    review.candidates.push({ id: row.id, syncId, category: row.category, name: row.name,
      signature: JSON.stringify(comparableMasterValue(row)) });
  }
  return review;
}

export async function restoreMissingMasters(reviewed: MasterRecoveryCandidate[]): Promise<number> {
  if (!shouldUseCloudSync() || !reviewed.length) throw new Error('再送対象を確認してください。');
  const context = masterSyncContext();
  const cloud = await fetchSyncedMasterRecords();
  validateCloudMasters(cloud);
  const rows = await getAllRecords<StoredMaster>(STORE_NAME);
  const review = reviewMissingMasters(rows, cloud);
  if (masterSyncContext() !== context || new Set(reviewed.map(row => row.id)).size !== reviewed.length ||
      reviewed.some(row => !review.candidates.some(candidate => sameMasterValue(candidate, row)))) {
    throw new Error('同期状態が変わりました。マスター一覧を確認し直してください。');
  }
  let restored = 0;
  for (const candidate of reviewed) {
    try {
      const current = await getAllRecords<StoredMaster>(STORE_NAME);
      if (masterSyncContext() !== context ||
          !reviewMissingMasters(current, cloud).candidates.some(row => sameMasterValue(row, candidate))) {
        throw new Error('端末の記録が変わりました。');
      }
      const local = current.find(row => row.id === candidate.id)!;
      const acknowledged = await createMissingMasterInSyncStore(local);
      await acknowledgeMaster(local, acknowledged, context);
      cloud.push(acknowledged);
      restored++;
    } catch (error) {
      throw new Error(`${restored}件確認できました。残りの再送を中止しました。${error instanceof Error ? error.message : ''} 一覧を確認し直してください。`);
    }
  }
  return restored;
}

export async function getMasterMigrationPreview(): Promise<MasterMigrationPreview> {
  if (!shouldUseCloudSync()) {
    return { unregistered: 0, matched: 0, conflicts: 0 };
  }

  const [localRecords, cloudRecords] = await Promise.all([
    getAllRecords<StoredMaster>(STORE_NAME),
    fetchSyncedMasterRecords(),
  ]);

  const cloudById = new Map(cloudRecords.map((record) => [String(record.id), record]));
  const cloudByKey = new Map<string, SyncedMasterRecord[]>();

  for (const cloud of cloudRecords) {
    const key = masterKey(cloud);
    const matches = cloudByKey.get(key) ?? [];
    matches.push(cloud);
    cloudByKey.set(key, matches);
  }

  const preview: MasterMigrationPreview = {
    unregistered: 0,
    matched: 0,
    conflicts: 0,
  };

  for (const local of localRecords) {
    const syncId = String(local.syncId || '').trim();
    if (syncId) {
      const cloud = cloudById.get(syncId);
      if (cloud && !cloud.deletedAt) {
        preview.matched += 1;
      } else {
        preview.conflicts += 1;
      }
      continue;
    }

    const sameKey = cloudByKey.get(masterKey(local)) ?? [];
    const activeMatches = sameKey.filter((record) => !record.deletedAt);
    const deletedMatches = sameKey.filter((record) => Boolean(record.deletedAt));

    if (activeMatches.length === 1 && deletedMatches.length === 0) {
      preview.matched += 1;
    } else if (activeMatches.length === 0 && deletedMatches.length === 0) {
      preview.unregistered += 1;
    } else {
      preview.conflicts += 1;
    }
  }

  return preview;
}

export async function executeMasterMigration(): Promise<MasterMigrationResult> {
  if (!shouldUseCloudSync()) {
    throw new Error('このプランではクラウド同期を利用できません。');
  }
  const context = masterSyncContext();

  const before = await getMasterMigrationPreview();
  if (before.conflicts > 0) {
    throw new Error(`衝突が${before.conflicts}件あるため、移行を中止しました。`);
  }

  const [localRecords, cloudRecords] = await Promise.all([
    getAllRecords<StoredMaster>(STORE_NAME),
    fetchSyncedMasterRecords(),
  ]);

  const cloudById = new Map(cloudRecords.map((record) => [String(record.id), record]));
  const cloudByKey = new Map<string, SyncedMasterRecord[]>();
  for (const cloud of cloudRecords) {
    const key = masterKey(cloud);
    const matches = cloudByKey.get(key) ?? [];
    matches.push(cloud);
    cloudByKey.set(key, matches);
  }

  let migrated = 0;

  for (const local of localRecords) {
    const syncId = String(local.syncId || '').trim();
    if (syncId) {
      const cloud = cloudById.get(syncId);
      if (!cloud || cloud.deletedAt) {
        throw new Error(`「${local.name}」の同期状態が変わったため、移行を中止しました。`);
      }
      continue;
    }

    const sameKey = cloudByKey.get(masterKey(local)) ?? [];
    const activeMatches = sameKey.filter((record) => !record.deletedAt);
    const deletedMatches = sameKey.filter((record) => Boolean(record.deletedAt));

    if (activeMatches.length === 1 && deletedMatches.length === 0) {
      const matched = activeMatches[0];
      await saveRecord<StoredMaster>(STORE_NAME, {
        ...local,
        syncId: matched.id,
        cloudUpdatedAt: matched.cloudUpdatedAt,
      });
      continue;
    }

    if (activeMatches.length !== 0 || deletedMatches.length !== 0) {
      throw new Error(`「${local.name}」に競合が見つかったため、移行を中止しました。`);
    }

    const synced = await pushMasterRecordToSyncStore(local);
    await acknowledgeMaster(local, synced, context);
    migrated += 1;

    cloudById.set(String(synced.id), synced);
    const key = masterKey(synced);
    const matches = cloudByKey.get(key) ?? [];
    matches.push(synced);
    cloudByKey.set(key, matches);
  }

  return {
    migrated,
    preview: await getMasterMigrationPreview(),
  };
}

export async function getMasterList(
  category?: MasterCategory,
): Promise<Master[]> {
  const masters = await getAllRecords<Master>(STORE_NAME);

  return masters
    .filter((master) => !category || master.category === category)
    .sort((a, b) => a.name.localeCompare(b.name, 'ja'));
}

export async function getMasterListForPageOpen(
  category?: MasterCategory,
  onReview?: (review: MasterSyncReview) => void,
): Promise<Master[]> {
  const context = masterSyncContext();
  try {
    const cloud = await pullMasterRecordsFromCloud();
    if (onReview) {
      if (cloud === null) onReview(emptyReview());
      else {
        const rows = await getAllRecords<StoredMaster>(STORE_NAME);
        if (masterSyncContext() !== context) throw new Error('ログインまたは農場が変わりました。');
        onReview(reviewMissingMasters(rows, cloud));
      }
    }
  } catch {
    onReview?.({ ...emptyReview(), error: 'マスターの同期を確認できませんでした。端末の記録を表示しています。' });
  }
  const masters = await getMasterList(category);
  if (masterSyncContext() !== context) throw new Error('ログインまたは農場が変わりました。画面を開き直してください。');
  return masters;
}

export async function getMaster(id: number): Promise<Master> {
  const master = await getRecordById<Master>(STORE_NAME, id);

  if (!master) {
    throw new Error('指定されたマスターが見つかりません。');
  }

  return master;
}

export async function checkMasterDuplicate(
  category: MasterCategory,
  name: string,
): Promise<boolean> {
  const normalizedName = name.trim().toLocaleLowerCase();
  const masters = await getAllRecords<Master>(STORE_NAME);

  return masters.some(
    (master) =>
      master.category === category &&
      master.name.trim().toLocaleLowerCase() === normalizedName,
  );
}

function normalizeMasterBarcode(input: MasterInput): MasterInput {
  if (input.barcode === undefined) return input;
  if (input.category !== 'feed') throw new Error('バーコードは飼料マスターのみ登録できます。');
  if (input.barcode === '') return input;
  const barcode = parseFeedBarcode(input.barcode);
  if (!barcode) throw new Error('正しいJANコード（8桁・13桁）またはメーカー商品コード（Code 39）を入力してください。');
  return { ...input, barcode };
}

export async function createMaster(input: MasterInput): Promise<Master> {
  input = normalizeMasterBarcode(input);
  const context = masterSyncContext();
  const cloudEnabled = shouldUseCloudSync();
  const now = new Date().toISOString();

  const master: StoredMaster = {
    ...input,
    id: Date.now(),
    name: input.name.trim(),
    active: true,
    createdAt: now,
    updatedAt: now,
    ...(cloudEnabled ? { masterSyncPending: true as const } : { masterSyncFreeEditPending: true as const }),
  };

  if (!await changeMatchingMaster(context, master.id, undefined, master, true)) {
    throw new Error(master.barcode ? '同じバーコード（JAN・Code 39）・名称が登録済み、または端末の状態が変わりました。飼料マスターを確認してください。' : '端末またはログインの情報が変わったため、マスターの保存を中止しました。');
  }
  await syncSavedMaster(master, context, cloudEnabled);
  return master;
}

export async function updateMaster(
  id: number,
  input: MasterInput,
): Promise<Master> {
  input = normalizeMasterBarcode(input);
  const context = masterSyncContext();
  const cloudEnabled = shouldUseCloudSync();
  const current = await getMaster(id);

  const updated: StoredMaster = {
    ...current,
    ...input,
    id,
    name: input.name.trim(),
    updatedAt: new Date().toISOString(),
    ...(cloudEnabled ? { masterSyncPending: true as const } : { masterSyncFreeEditPending: true as const }),
  };

  if (!await changeMatchingMaster(context, id, current, updated, true)) {
    throw new Error(updated.barcode ? '同じバーコード（JAN・Code 39）・名称が登録済み、または端末の状態が変わりました。飼料マスターを確認してください。' : '端末またはログインの情報が変わったため、マスターの更新を中止しました。');
  }
  await syncSavedMaster(updated, context, cloudEnabled);
  return updated;
}

/** Attach a scanned JAN to an existing active feed without rewriting its other fields. */
export async function attachFeedBarcode(id: number, expectedName: string, value: string): Promise<Master> {
  const barcode = parseFeedBarcode(value);
  if (!barcode) throw new Error('正しいJANコードまたはメーカー商品コード（Code 39）を入力してください。');
  const context = masterSyncContext();
  const cloudEnabled = shouldUseCloudSync();
  const current = await getMaster(id) as StoredMaster;
  if (current.category !== 'feed' || !current.active || current.name !== expectedName || current.barcode) {
    throw new Error('飼料マスターの状態が変わりました。再度照合してください。');
  }
  const updated: StoredMaster = {
    ...current, barcode, updatedAt: new Date().toISOString(),
    ...(cloudEnabled ? { masterSyncPending: true as const } : { masterSyncFreeEditPending: true as const }),
  };
  if (!await changeMatchingMaster(context, id, current, updated, true)) {
    throw new Error('同じバーコード（JAN・Code 39）・名称が登録済み、または飼料マスターの状態が変わりました。再度照合してください。');
  }
  await syncSavedMaster(updated, context, cloudEnabled);
  if (context !== masterSyncContext()) throw new Error('ログインまたは農場が変わりました。画面を開き直してください。');
  return updated;
}

export async function deleteMaster(id: number): Promise<void> {
  const current = await getMaster(id);

  if (shouldUseCloudSync()) {
    await deleteMasterRecordFromSyncStore(current);
  }

  await deleteRecord(STORE_NAME, id);
}
