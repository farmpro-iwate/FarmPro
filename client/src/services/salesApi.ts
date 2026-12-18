import {
  deleteRecord,
  getAllRecords,
  getRecordById,
  saveRecord,
  saveRecordPreservingTimestamps,
} from '../storage/repository';
import { getCurrentFarmProPlanId } from '../plans/current-plan';
import { getFarmProPlan } from '../plans/policy';
import { getAuthToken } from './authClient';

export type SaleStatus = '出荷予定' | '出荷済み' | '販売済み' | '取消';
export type TargetType = '子牛' | '成牛' | 'その他';

export type SaleProductionCostBreakdownSnapshot = {
  acquisition: number;
  feed: number;
  medical: number;
  breeding: number;
  other: number;
  farmCommon?: number;
  adjustment?: number;
  total: number;
  /** Expense IDs actually included when this snapshot was calculated. */
  includedExpenseIds?: string[];
  includedExpenseAmounts?: Record<string, number>;
};

export type SaleRecord = {
  id: string;
  /** Cloud identity of a synced sale; differs from the local IndexedDB ID. */
  syncRecordId?: string;
  targetType: TargetType;
  targetNumber: string;
  targetName: string;
  sex: string;
  birthday: string;
  motherName: string;
  calfId?: string;
  cattleId?: string;
  calvingId?: string;
  motherCowId?: string;
  cowName?: string;
  shippingPlanDate: string;
  shippingDate: string;
  saleDate: string;
  buyer: string;
  marketName: string;
  saleWeight: string;
  salePrice: string;
  status: SaleStatus;
  reason: string;
  memo: string;
  productionCostSnapshot?: number;
  profitSnapshot?: number;
  productionCostBreakdownSnapshot?: SaleProductionCostBreakdownSnapshot;
  costSnapshotAt?: string;
  createdAt: string;
  updatedAt: string;
};

type SyncedSaleRecord = SaleRecord & {
  syncRecordId?: string;
  cloudUpdatedAt?: string;
  cloudSyncPending?: boolean;
  deletedAt?: string;
};

type CloudSaleRecord = Omit<Partial<SyncedSaleRecord>, 'id'> & {
  id: string;
  cloudUpdatedAt?: string;
  deletedAt?: string;
};

type CalfLinkRecord = {
  id: number | string;
  calfNumber?: string;
  earTag?: string;
  identificationNumber?: string;
  name?: string;
  sex?: string;
  birthday?: string;
  birthDate?: string;
  calvingId?: string;
  recipientCowId?: string;
  motherCowId?: string;
  geneticMotherCowId?: string;
  recipientCowName?: string;
  motherName?: string;
  motherCowName?: string;
  geneticMotherCowName?: string;
};

type CattleLinkRecord = {
  id: number | string;
  earTag?: string;
  identificationNumber?: string;
  name?: string;
};

export type SaleInput = Omit<
  SaleRecord,
  'id' | 'createdAt' | 'updatedAt' | 'cowName' | 'productionCostSnapshot' | 'profitSnapshot' | 'productionCostBreakdownSnapshot' | 'costSnapshotAt'
>;

export const emptySaleInput: SaleInput = {
  targetType: '子牛',
  targetNumber: '',
  targetName: '',
  sex: '',
  birthday: '',
  motherName: '',
  calfId: '',
  cattleId: '',
  calvingId: '',
  motherCowId: '',
  shippingPlanDate: '',
  shippingDate: '',
  saleDate: '',
  buyer: '',
  marketName: '',
  saleWeight: '',
  salePrice: '',
  status: '出荷予定',
  reason: '',
  memo: '',
};

function validateSaleInput(input: SaleInput) {
  if (input.status === '出荷済み' && !input.shippingDate) {
    throw new Error('出荷済みにする場合は、出荷日を入力してください。');
  }

  if (input.status === '販売済み' && !input.saleDate) {
    throw new Error('販売済みにする場合は、販売日を入力してください。');
  }
}

function createSaleId() {
  return `sale-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function shouldUseCloudSync() {
  return getFarmProPlan(getCurrentFarmProPlanId()).multiDeviceSync;
}

function parseTimestamp(value?: string) {
  if (!value) return Number.NaN;
  return Date.parse(value);
}

function cloudRecordIsNewer(cloud: CloudSaleRecord, local: SyncedSaleRecord) {
  const cloudTime = parseTimestamp(cloud.cloudUpdatedAt);
  const localCloudTime = parseTimestamp(local.cloudUpdatedAt);
  if (Number.isNaN(cloudTime)) return false;
  if (Number.isNaN(localCloudTime)) return true;
  return cloudTime > localCloudTime;
}

async function readSyncError(response: Response) {
  try {
    const body = await response.json() as { message?: string };
    return body.message || `出荷・販売記録のクラウド同期に失敗しました（${response.status}）`;
  } catch {
    return `出荷・販売記録のクラウド同期に失敗しました（${response.status}）`;
  }
}

async function syncSaleRecordToCloud(record: SyncedSaleRecord): Promise<CloudSaleRecord | null> {
  if (!shouldUseCloudSync()) return null;

  const token = getAuthToken();
  if (!token) return null;

  const syncRecordId = record.syncRecordId || `sale:${record.id}`;
  const response = await fetch(`/api/sales/record-sync/${encodeURIComponent(syncRecordId)}`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ ...record, id: syncRecordId, syncRecordId }),
  });

  if (!response.ok) throw new Error(await readSyncError(response));
  return response.json() as Promise<CloudSaleRecord>;
}

async function syncSaleDeletionToCloud(syncRecordId: string) {
  if (!shouldUseCloudSync()) return;

  const token = getAuthToken();
  if (!token) return;

  const response = await fetch(`/api/sales/record-sync/${encodeURIComponent(syncRecordId)}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}` },
  });

  if (!response.ok) throw new Error(await readSyncError(response));
}

async function syncSaleAfterLocalSave(record: SyncedSaleRecord) {
  try {
    const synced = await syncSaleRecordToCloud(record);
    if (!synced?.cloudUpdatedAt) return;

    await saveRecordPreservingTimestamps<SyncedSaleRecord>('sales', {
      ...record,
      syncRecordId: synced.id || record.syncRecordId || `sale:${record.id}`,
      cloudUpdatedAt: synced.cloudUpdatedAt,
      cloudSyncPending: false,
    });
  } catch (error) {
    console.warn('出荷・販売記録は端末内に保存しましたが、クラウド同期に失敗しました。', error);
  }
}

function localIdFromSyncId(syncId: string) {
  return syncId.startsWith('sale:') ? syncId.slice('sale:'.length) : syncId;
}

function normalizeCloudSale(record: CloudSaleRecord, localId: string): SyncedSaleRecord {
  const rawBreakdown = record.productionCostBreakdownSnapshot as Partial<SaleProductionCostBreakdownSnapshot> | undefined;
  const breakdown = rawBreakdown
    ? {
        acquisition: Number(rawBreakdown.acquisition || 0),
        feed: Number(rawBreakdown.feed || 0),
        medical: Number(rawBreakdown.medical || 0),
        breeding: Number(rawBreakdown.breeding || 0),
        other: Number(rawBreakdown.other || 0),
        ...(rawBreakdown.farmCommon === undefined ? {} : { farmCommon: Number(rawBreakdown.farmCommon || 0) }),
        ...(rawBreakdown.adjustment === undefined ? {} : { adjustment: Number(rawBreakdown.adjustment || 0) }),
        total: Number(rawBreakdown.total || 0),
        ...(Array.isArray(rawBreakdown.includedExpenseIds) &&
            rawBreakdown.includedExpenseIds.every((id) => typeof id === 'string')
          ? { includedExpenseIds: [...rawBreakdown.includedExpenseIds] } : {}),
        ...(rawBreakdown.includedExpenseAmounts && typeof rawBreakdown.includedExpenseAmounts === 'object' &&
            Object.values(rawBreakdown.includedExpenseAmounts).every((amount) => Number.isFinite(amount) && amount >= 0)
          ? { includedExpenseAmounts: { ...rawBreakdown.includedExpenseAmounts } } : {}),
      }
    : undefined;

  return {
    id: localId,
    targetType: (record.targetType || '子牛') as TargetType,
    targetNumber: String(record.targetNumber || ''),
    targetName: String(record.targetName || ''),
    sex: String(record.sex || ''),
    birthday: String(record.birthday || ''),
    motherName: String(record.motherName || ''),
    calfId: String(record.calfId || ''),
    cattleId: String(record.cattleId || ''),
    calvingId: String(record.calvingId || ''),
    motherCowId: String(record.motherCowId || ''),
    shippingPlanDate: String(record.shippingPlanDate || ''),
    shippingDate: String(record.shippingDate || ''),
    saleDate: String(record.saleDate || ''),
    buyer: String(record.buyer || ''),
    marketName: String(record.marketName || ''),
    saleWeight: String(record.saleWeight || ''),
    salePrice: String(record.salePrice || ''),
    status: (record.status || '出荷予定') as SaleStatus,
    reason: String(record.reason || ''),
    memo: String(record.memo || ''),
    productionCostSnapshot: record.productionCostSnapshot === undefined
      ? undefined
      : Number(record.productionCostSnapshot),
    profitSnapshot: record.profitSnapshot === undefined
      ? undefined
      : Number(record.profitSnapshot),
    productionCostBreakdownSnapshot: breakdown,
    costSnapshotAt: record.costSnapshotAt ? String(record.costSnapshotAt) : undefined,
    createdAt: String(record.createdAt || ''),
    updatedAt: String(record.updatedAt || ''),
    syncRecordId: String(record.id),
    cloudUpdatedAt: record.cloudUpdatedAt,
    cloudSyncPending: false,
  };
}

async function pullSaleChangesFromCloud() {
  if (!shouldUseCloudSync()) return 0;

  const token = getAuthToken();
  if (!token) return 0;

  const response = await fetch('/api/sales/record-sync', {
    headers: { Authorization: `Bearer ${token}` },
    cache: 'no-store',
  });
  if (!response.ok) throw new Error(await readSyncError(response));

  const cloudRecords = await response.json() as CloudSaleRecord[];
  const localRecords = await getAllRecords<SyncedSaleRecord>('sales');
  const localBySyncId = new Map<string, SyncedSaleRecord>();

  for (const item of localRecords) {
    localBySyncId.set(item.syncRecordId || `sale:${item.id}`, item);
  }

  let applied = 0;

  for (const cloud of cloudRecords) {
    const syncId = String(cloud.id || '').trim();
    if (!syncId) continue;

    const local = localBySyncId.get(syncId);

    if (cloud.deletedAt) {
      if (!local) continue;
      if (local.cloudSyncPending) continue;
      if (!cloudRecordIsNewer(cloud, local)) continue;

      await deleteRecord('sales', local.id);
      localBySyncId.delete(syncId);
      applied += 1;
      continue;
    }

    if (local) {
      if (local.cloudSyncPending) continue;
      if (!cloudRecordIsNewer(cloud, local)) continue;

      const saved = await saveRecordPreservingTimestamps<SyncedSaleRecord>(
        'sales',
        normalizeCloudSale(cloud, local.id),
      );
      localBySyncId.set(syncId, saved);
      applied += 1;
      continue;
    }

    const localId = localIdFromSyncId(syncId);
    if (!localId) continue;

    const saved = await saveRecordPreservingTimestamps<SyncedSaleRecord>(
      'sales',
      normalizeCloudSale(cloud, localId),
    );
    localBySyncId.set(syncId, saved);
    applied += 1;
  }

  return applied;
}

export function matchingCalves(record: SaleRecord, calves: CalfLinkRecord[]) {
  if (record.targetType !== '子牛') return [];

  const calfId = String(record.calfId || '').trim();
  const calvingId = String(record.calvingId || '').trim();
  const targetNumber = String(record.targetNumber || '').trim();
  const targetName = String(record.targetName || '').trim();
  const birthday = String(record.birthday || '').slice(0, 10);
  const sex = String(record.sex || '').trim();
  const motherName = String(record.motherName || '').trim();

  const directMatches = calves.filter((calf) => {
    const sameCalving = Boolean(calvingId && String(calf.calvingId || '') === calvingId);

    const calfNumbers = [calf.calfNumber, calf.earTag, calf.identificationNumber]
      .map((value) => String(value || '').trim())
      .filter(Boolean);
    const calfBirthday = String(calf.birthday || calf.birthDate || '').slice(0, 10);
    const calfName = String(calf.name || '').trim();

    // A local calf ID or matching name alone is never enough to override an
    // explicit and conflicting calving link, ear tag or date of birth.
    if (calvingId && !sameCalving) return false;
    if (targetNumber && calfNumbers.length > 0 && !calfNumbers.includes(targetNumber)) return false;
    if (birthday && calfBirthday && birthday !== calfBirthday) return false;
    if (targetName && calfName && calfName !== '耳標未装着' && targetName !== calfName) return false;

    // A historical calving link may be reused by another child record.
    // Never bind a sale to an explicitly different ear tag, birth date
    // or registered name solely because the calving ID matches.
    if (sameCalving) {
      if (targetNumber && calfNumbers.length > 0 && !calfNumbers.includes(targetNumber)) return false;
      if (birthday && calfBirthday && birthday !== calfBirthday) return false;
      if (targetName && calfName && calfName !== '耳標未装着' && targetName !== calfName) return false;
      return Boolean(targetNumber || birthday || targetName);
    }

    if (calfId && String(calf.id) === calfId) {
      const comparableNumber = Boolean(targetNumber && calfNumbers.length > 0);
      const comparableBirthday = Boolean(birthday && calfBirthday);
      const comparableName = Boolean(targetName && calfName && calfName !== '耳標未装着');

      if (comparableNumber && !calfNumbers.includes(targetNumber)) return false;
      if (comparableBirthday && calfBirthday !== birthday) return false;
      if (comparableName && calfName !== targetName) return false;

      return comparableNumber || comparableBirthday || comparableName;
    }

    const numberAndBirthdayMatch = Boolean(targetNumber && birthday) &&
      calfNumbers.includes(targetNumber) && calfBirthday === birthday;
    const nameAndBirthdayMatch = Boolean(targetName && birthday) &&
      calfName === targetName && calfBirthday === birthday;

    return numberAndBirthdayMatch || nameAndBirthdayMatch;
  });

  if (directMatches.length > 0) return directMatches;
  // Explicit calving links with conflicting identity must not fall back to
  // approximate birth-date/sex matching and reattach to a different calf.
  if (calvingId || !birthday) return [];

  const legacyMatches = calves.filter((calf) => {
    const calfBirthday = String(calf.birthday || calf.birthDate || '').slice(0, 10);
    if (calfBirthday !== birthday) return false;

    if (sex && String(calf.sex || '').trim() !== sex) return false;

    if (motherName) {
      const calfMotherNames = [
        calf.recipientCowName,
        calf.motherName,
        calf.motherCowName,
        calf.geneticMotherCowName,
      ]
        .map((value) => String(value || '').trim())
        .filter(Boolean);
      if (!calfMotherNames.includes(motherName)) return false;
    }

    return Boolean(sex || motherName);
  });

  return legacyMatches.length === 1 ? legacyMatches : [];
}

function resolveCalfLink(record: SaleRecord, calves: CalfLinkRecord[]) {
  if (record.targetType !== '子牛') return null;

  const matches = matchingCalves(record, calves);
  if (matches.length !== 1) return null;

  const calf = matches[0];
  return {
    calfId: String(calf.id),
    calvingId: String(calf.calvingId || record.calvingId || ''),
    motherCowId: String(
      calf.recipientCowId ||
      calf.motherCowId ||
      calf.geneticMotherCowId ||
      record.motherCowId ||
      '',
    ),
  };
}

function resolveMotherCowId(record: SaleRecord, calves: CalfLinkRecord[]) {
  if (record.targetType !== '子牛') return '';
  if (record.motherCowId) return record.motherCowId;

  const matches = matchingCalves(record, calves);
  if (matches.length !== 1) return '';
  const calf = matches[0];
  return String(calf.recipientCowId || calf.motherCowId || calf.geneticMotherCowId || '').trim();
}

function resolveMotherName(record: SaleRecord, calves: CalfLinkRecord[]) {
  const direct = String(record.motherName || '').trim();
  if (direct) return direct;

  const matches = matchingCalves(record, calves);
  if (matches.length !== 1) return '';
  const calf = matches[0];
  return String(
    calf.recipientCowName || calf.motherName || calf.motherCowName || calf.geneticMotherCowName || '',
  ).trim();
}

function resolveMotherCattle(
  motherCowId: string,
  motherName: string,
  cattle: CattleLinkRecord[],
) {
  const normalizedMotherId = String(motherCowId || '').trim();
  if (normalizedMotherId) {
    const idMatches = cattle.filter((cow) =>
      [cow.id, cow.earTag, cow.identificationNumber]
        .map((value) => String(value || '').trim())
        .filter(Boolean)
        .includes(normalizedMotherId),
    );
    if (idMatches.length === 1) return idMatches[0];
  }

  const normalizedMotherName = String(motherName || '').trim();
  if (!normalizedMotherName) return null;
  const nameMatches = cattle.filter(
    (cow) => String(cow.name || '').trim() === normalizedMotherName,
  );
  return nameMatches.length === 1 ? nameMatches[0] : null;
}

export function recordToInput(record: SaleRecord): SaleInput {
  return {
    targetType: record.targetType || '子牛',
    targetNumber: record.targetNumber || '',
    targetName: record.targetName || '',
    sex: record.sex || '',
    birthday: record.birthday || '',
    motherName: record.motherName || '',
    calfId: record.calfId || '',
    cattleId: record.cattleId || '',
    calvingId: record.calvingId || '',
    motherCowId: record.motherCowId || '',
    shippingPlanDate: record.shippingPlanDate || '',
    shippingDate: record.shippingDate || '',
    saleDate: record.saleDate || '',
    buyer: record.buyer || '',
    marketName: record.marketName || '',
    saleWeight: record.saleWeight || '',
    salePrice: record.salePrice || '',
    status: record.status || '出荷予定',
    reason: record.reason || '',
    memo: record.memo || '',
  };
}

export async function getSalesList(options: { requireCloudSync?: boolean } = {}): Promise<SaleRecord[]> {
  // Only critical write paths should require a fresh cloud view. Ordinary lists
  // can continue showing local data during a temporary network interruption.
  if (options.requireCloudSync && shouldUseCloudSync()) {
    if (!getAuthToken()) {
      throw new Error('最新の出荷・販売記録を確認できません。再ログイン後に登録してください。');
    }
    try {
      await pullSaleChangesFromCloud();
    } catch {
      throw new Error('最新の出荷・販売記録をクラウドから確認できません。二重登録防止のため保存を中止しました。通信状態を確認してください。');
    }
  } else {
    try {
      await pullSaleChangesFromCloud();
    } catch (error) {
      console.warn('出荷・販売記録のクラウド取り込みをスキップしました。', error);
    }
  }

  const [records, calves, cattle] = await Promise.all([
    getAllRecords<SaleRecord>('sales'),
    getAllRecords<CalfLinkRecord>('calves'),
    getAllRecords<CattleLinkRecord>('cattle'),
  ]);

  return records.map((record) => {
    if (record.targetType !== '子牛') return record;

    const calfLink = resolveCalfLink(record, calves);
    const linkedRecord = calfLink ? { ...record, ...calfLink } : record;
    const motherCowId = resolveMotherCowId(linkedRecord, calves);
    const motherName = resolveMotherName(linkedRecord, calves);
    const motherCattle = resolveMotherCattle(motherCowId, motherName, cattle);

    return {
      ...linkedRecord,
      ...(motherCattle ? {
        cowId: String(motherCattle.id),
        cattleId: String(motherCattle.id),
        cowName: String(motherCattle.name || motherName),
      } : {
        ...(motherCowId ? { cowId: motherCowId, cattleId: motherCowId } : {}),
        ...(motherName ? { cowName: motherName } : {}),
      }),
    };
  });
}

export async function getSale(id: string): Promise<SaleRecord> {
  const record = await getRecordById<SaleRecord>('sales', id);

  if (!record) {
    throw new Error('出荷・販売記録を取得できませんでした。');
  }

  return record;
}

export async function createSale(
  input: SaleInput,
): Promise<SaleRecord> {
  validateSaleInput(input);

  const now = new Date().toISOString();
  const id = createSaleId();

  const pending: SyncedSaleRecord = {
    id,
    ...input,
    syncRecordId: `sale:${id}`,
    cloudSyncPending: shouldUseCloudSync(),
    createdAt: now,
    updatedAt: now,
  };

  if (shouldUseCloudSync()) {
    if (!getAuthToken()) throw new Error('販売記録の登録には再ログインが必要です。');
    // Server-side duplicate validation must succeed before the new record
    // is ever written to IndexedDB. Rejecting a conflict cannot leave a
    // phantom sale on the device.
    const synced = await syncSaleRecordToCloud(pending);
    if (!synced?.cloudUpdatedAt) throw new Error('販売記録のクラウド保存を確認できません。再読み込みして確認してください。');
    return saveRecordPreservingTimestamps<SyncedSaleRecord>('sales', {
      ...pending, syncRecordId: synced.id, cloudUpdatedAt: synced.cloudUpdatedAt,
      cloudSyncPending: false,
    });
  }

  const saved = await saveRecord<SyncedSaleRecord>('sales', pending);
  await syncSaleAfterLocalSave(saved);
  return saved;
}

export async function updateSale(
  id: string,
  input: SaleInput,
  options?: { preserveSoldCalfStatus?: boolean },
): Promise<SaleRecord> {
  if (options?.preserveSoldCalfStatus) input = { ...input, targetType: '子牛', status: '販売済み' };
  validateSaleInput(input);

  const existing = await getRecordById<SyncedSaleRecord>('sales', id);

  if (!existing) {
    throw new Error('出荷・販売記録を更新できませんでした。');
  }
  if (options?.preserveSoldCalfStatus && (existing.targetType !== '子牛' || existing.status !== '販売済み')) {
    throw new Error('販売済み状態が変更されています。画面を開き直してください。');
  }
  const marker = await getRecordById<{ id: string }>('metadata', `settlement:sale:${id}`);
  if (marker) throw new Error('精算登録済みの販売記録は変更できません。');

  const pending: SyncedSaleRecord = {
    ...existing,
    ...input,
    id,
    syncRecordId: existing.syncRecordId || `sale:${id}`,
    // A Free edit is not acknowledged by the retained cloud revision.
    cloudSyncPending: shouldUseCloudSync() || Boolean(existing.cloudUpdatedAt) || existing.cloudSyncPending === true,
    updatedAt: new Date().toISOString(),
  };

  // A sold/synced record can have been settled on another device. A cloud
  // rejection must occur before changing IndexedDB, not after a local success.
  if (shouldUseCloudSync() && (existing.cloudUpdatedAt || existing.status === '販売済み' ||
      (existing.syncRecordId && existing.cloudSyncPending !== true))) {
    if (!getAuthToken()) throw new Error('販売記録の確認のため、再ログインしてください。');
    const synced = await syncSaleRecordToCloud(pending);
    if (!synced?.cloudUpdatedAt) throw new Error('販売記録の保存結果を確認できません。読み直して確認してください。');
    return saveRecordPreservingTimestamps<SyncedSaleRecord>('sales', {
      ...pending, syncRecordId: synced.id, cloudUpdatedAt: synced.cloudUpdatedAt, cloudSyncPending: false,
    });
  }

  const saved = await saveRecord<SyncedSaleRecord>('sales', pending);

  await syncSaleAfterLocalSave(saved);
  return saved;
}

export async function deleteSale(id: string): Promise<void> {
  const existing = await getRecordById<SyncedSaleRecord>('sales', id);
  const syncRecordId = existing?.syncRecordId || `sale:${id}`;

  const marker = await getRecordById<{ id: string }>('metadata', `settlement:sale:${id}`);
  if (marker) throw new Error('精算登録済みの販売記録は削除できません。');
  if (shouldUseCloudSync() && (existing?.cloudUpdatedAt || existing?.status === '販売済み' ||
      (existing?.syncRecordId && existing.cloudSyncPending !== true))) {
    if (!getAuthToken()) throw new Error('販売記録の確認のため、再ログインしてください。');
    await syncSaleDeletionToCloud(syncRecordId);
    await deleteRecord('sales', id);
    return;
  }

  await deleteRecord('sales', id);

  try {
    await syncSaleDeletionToCloud(syncRecordId);
  } catch (error) {
    console.warn('出荷・販売記録は端末内から削除しましたが、クラウド削除同期に失敗しました。', error);
  }
}
