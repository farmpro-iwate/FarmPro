import {observeUsageSave} from './usageAnalyticsTracking';
import { matchingPromotionSource, promotionSourceSyncId } from './animalPromotionIdentity';
import { fetchSyncedCattleRecords } from './cattleRecordSyncApi';
import { compatibleAnimalUid, sameAnimalUid, uniqueAnimalUid } from './animalUidIdentity';
import { effectiveCalfStatus, matchesCompletedCalfSale, uniqueCompletedCalfSale, type SoldCalfViewSale } from './soldCalfClassificationGuard';
import { getSalesList } from './salesApi';
import { Calf, CalfInput } from '../types/calf';
import type { AnimalLifecycle, AnimalLifecycleChange, AnimalLifecycleIdentity } from '../types/animalLifecycle';
import { applyAnimalLifecycleChange, assertAnimalLifecycleIdentity, isAnimalBreedingInactive, isAnimalDeceased, validateAnimalLifecycle } from '../utils/animalLifecycle';
import { Cattle, CattleSex } from '../types/cattle';
import { createCattle, getCattleList } from './api';
import { findResumableCalfPromotion } from './calfPromotionRecovery';
import { calfRecordForCloud, syncCalfCreatedFromCalving, type CalfRecordForSync } from './calfRecordSync';
import { getRetainedCalfProductionCost } from './cattleAcquisitionCost';
import {
  getAllRecords,
  getRecordById,
} from '../storage/repository';
import type { StoredRecord } from '../storage/types';
import {
  assertAnimalSyncContext, canRetryAnimalSyncOnPage, changeMatchingAnimal, deleteMatchingUnsharedCalf,
  getAnimalSyncContext, isOwnedAnimalSyncPending, newAnimalSyncOrigin, sameAnimalSyncRecord, reconcileConfirmedPromotionLinks,
  withAnimalSync, withAnimalSyncRequest, type AnimalSyncContext, type AnimalSyncOrigin,
} from './animalRecordSyncSafety';

type CalfSyncBase = { record: Record<string, unknown>; cloudUpdatedAt?: string };
type CalfSyncMetadata = {
  cloudSyncPending?: boolean;
  animalSyncOrigin?: AnimalSyncOrigin;
  animalSyncBase?: CalfSyncBase | null;
  animalSyncAttempt?: Record<string, unknown>;
  syncWarning?: string | null;
};

export type StoredCalf = Calf & StoredRecord & CalfSyncMetadata & {
  calvingId?: string;
  birthDate?: string;
  earTag?: string;
  motherCowName?: string;
  recipientCowId?: string;
  recipientCowName?: string;
  geneticMotherCowId?: string;
  memo?: string;
  cloudUpdatedAt?: string;
  syncRecordId?: string;
  deletedAt?: string;
};

type CloudCalfRecord = Omit<Partial<Calf>, 'id'> & {
  [key: string]: unknown;
  id: string;
  birthDate?: string;
  earTag?: string;
  memo?: string;
  cloudUpdatedAt?: string;
  deletedAt?: string;
};

function normalizeInput(input: CalfInput): CalfInput {
  const { lifecycle, ...fields } = input;
  if (lifecycle !== undefined) validateAnimalLifecycle(lifecycle, { birthday: input.birthday });
  return {
    ...fields,
    ...(lifecycle === undefined ? {} : { lifecycle }),
    calfNumber: String(input.calfNumber || '').trim(),
    identificationNumber: String(input.identificationNumber || '').trim(),
    name: String(input.name || '').trim(),
    motherName: String(input.motherName || '').trim(),
    motherCowId: String(input.motherCowId || '').trim(),
    motherCowName: String(input.motherCowName || '').trim(),
    breedingMethod: String(input.breedingMethod || '').trim(),
    breedingId: String(input.breedingId || '').trim(),
    recipientCowId: String(input.recipientCowId || '').trim(),
    recipientCowName: String(input.recipientCowName || '').trim(),
    geneticMotherCowId: String(input.geneticMotherCowId || '').trim(),
    geneticMotherCowName: String(input.geneticMotherCowName || '').trim(),
    sireName: String(input.sireName || '').trim(),
    note: String(input.note || '').trim(),
  };
}

function normalizeCattleSex(sex?: string): CattleSex {
  if (sex === '雄' || sex === 'オス') return '雄';
  if (sex === '去勢') return '去勢';
  return '雌';
}

function parseTimestamp(value?: string) {
  if (!value) return Number.NaN;
  return Date.parse(value);
}

function parseCalfId(id: string) {
  const numericId = Number(id);
  if (!Number.isInteger(numericId) || numericId <= 0) {
    throw new Error('指定された子牛が見つかりません。');
  }
  return numericId;
}

function calfSyncId(record: Pick<StoredCalf, 'id' | 'calvingId' | 'syncRecordId'>) {
  if (record.syncRecordId) return record.syncRecordId;
  return record.calvingId ? `calving:${record.calvingId}` : undefined;
}

function cloudRecordIsNewer(cloud: CloudCalfRecord, local: StoredCalf) {
  const cloudServerTime = parseTimestamp(cloud.cloudUpdatedAt);
  const localCloudTime = parseTimestamp(local.cloudUpdatedAt);

  if (!Number.isNaN(cloudServerTime)) {
    if (Number.isNaN(localCloudTime)) return true;
    return cloudServerTime > localCloudTime;
  }

  const cloudTime = parseTimestamp(cloud.updatedAt);
  const localTime = parseTimestamp(local.updatedAt);
  if (Number.isNaN(cloudTime)) return false;
  if (Number.isNaN(localTime)) return true;
  return cloudTime > localTime;
}

const CALF_SYNC_PENDING = 'この端末に保存済みですが、クラウド同期を保留しています。';

function hasUnconfirmedCalfChanges(record: StoredCalf): boolean {
  if (typeof record.cloudSyncPending === 'boolean') return record.cloudSyncPending;
  const confirmedAt = parseTimestamp(record.cloudUpdatedAt);
  const editedAt = parseTimestamp(record.updatedAt);
  return !Number.isFinite(confirmedAt) || !Number.isFinite(editedAt) || editedAt > confirmedAt;
}

/** Prepare the queue alongside the source row; callers save both in the same transaction. */
export function prepareCalfSyncRecord<T extends CalfRecordForSync>(
  next: T, previous: T | undefined, context: AnimalSyncContext,
): T & CalfSyncMetadata {
  assertAnimalSyncContext(context);
  const prior = previous as (T & CalfSyncMetadata) | undefined;
  if (!context.cloudEnabled) return {
    ...next, cloudSyncPending: true, syncWarning: undefined,
    animalSyncOrigin: undefined, animalSyncBase: undefined, animalSyncAttempt: undefined,
  };
  const ownsPrior = prior && isOwnedAnimalSyncPending(prior, context);
  return {
    ...next,
    cloudSyncPending: true,
    animalSyncOrigin: ownsPrior ? prior.animalSyncOrigin : newAnimalSyncOrigin(context),
    animalSyncBase: ownsPrior ? prior.animalSyncBase : previous ? {
      record: calfRecordForCloud(previous),
      cloudUpdatedAt: typeof previous.cloudUpdatedAt === 'string' ? previous.cloudUpdatedAt : undefined,
    } : null,
    animalSyncAttempt: ownsPrior ? prior.animalSyncAttempt : undefined,
    syncWarning: undefined,
  };
}

/** Compare the server's defaults and legacy aliases, without device-local IDs or queue fields. */
function calfContent(record: Record<string, unknown>, includeUpdatedAt: boolean) {
  const fields = Object.fromEntries(Object.entries(record).filter(([key]) =>
    !['id', 'syncRecordId', 'cloudUpdatedAt', 'cloudSyncPending', 'syncWarning',
      'promotedCattleId'].includes(key) &&
    !key.startsWith('animalSync') && (includeUpdatedAt || key !== 'updatedAt'),
  ));
  const stringFields = ['calvingId', 'calfNumber', 'temporaryCalfNumber', 'identificationNumber',
    'name', 'birthday', 'sex', 'motherName', 'motherCowId', 'motherCowName', 'breedingMethod',
    'breedingId', 'geneticMotherCowId', 'geneticMotherCowName', 'recipientCowId', 'recipientCowName',
    'sireName', 'weaningPlannedDate', 'weaningDate', 'milkEndDate', 'motherSeparationDate', 'promotedAt', 'note'];
  for (const key of stringFields) fields[key] = record[key] ?? '';
  fields.birthday = record.birthday || record.birthDate || '';
  fields.calfNumber = record.calfNumber || record.earTag || '';
  fields.note = record.note ?? record.memo ?? '';
  for (const [alias, canonical] of [['birthDate', 'birthday'], ['earTag', 'calfNumber'], ['memo', 'note']]) {
    if (record[alias] === undefined || record[alias] === fields[canonical]) delete fields[alias];
  }
  for (const key of ['startWeight', 'currentWeight', 'elapsedDays', 'milkAmount', 'starterAmount',
    'weaningWeight', 'weaningStarterAmount']) fields[key] = Number(record[key] ?? 0);
  fields.feedingMethod = record.feedingMethod ?? '人工哺育';
  fields.weaningStatus = record.weaningStatus ?? '離乳前';
  fields.managementStatus = record.managementStatus ?? '育成中';
  if (!fields.deletedAt) delete fields.deletedAt;
  return fields;
}

function sameCalfContent(left: Record<string, unknown>, right: Record<string, unknown>, exactSave = false) {
  return sameAnimalSyncRecord(calfContent(left, exactSave), calfContent(right, exactSave));
}

async function readCloudSyncError(response: Response) {
  try {
    const body = await response.json() as { message?: string };
    return body.message || `子牛台帳のクラウド同期に失敗しました（${response.status}）`;
  } catch {
    return `子牛台帳のクラウド同期に失敗しました（${response.status}）`;
  }
}

async function fetchCloudCalves(context: AnimalSyncContext): Promise<CloudCalfRecord[]> {
  assertAnimalSyncContext(context);
  if (!context.token || !context.farmId || !context.userId) {
    throw new Error('ログイン情報がないため、子牛台帳の同期を保留しています。');
  }
  return withAnimalSyncRequest(async (signal) => {
    const response = await fetch('/api/calves/record-sync', {
      headers: { Authorization: `Bearer ${context.token}` }, cache: 'no-store', signal,
    });
    if (!response.ok) throw new Error(await readCloudSyncError(response));
    const records = await response.json() as CloudCalfRecord[];
    assertAnimalSyncContext(context);
    if (!Array.isArray(records) || records.some(record => !record || typeof record.id !== 'string' || !record.id)) {
      throw new Error('子牛台帳のクラウド応答を確認できませんでした。');
    }
    return records;
  });
}

function assertRetryPage(retrying: boolean) {
  if (retrying && !canRetryAnimalSyncOnPage(window.location.pathname)) {
    throw new Error(CALF_SYNC_PENDING);
  }
}

async function acknowledgeCalf(
  record: StoredCalf, remote: CloudCalfRecord, context: AnimalSyncContext, retrying: boolean,
): Promise<boolean> {
  assertAnimalSyncContext(context);
  assertRetryPage(retrying);
  if (remote.id !== calfSyncId(record) || remote.deletedAt ||
      !Number.isFinite(parseTimestamp(remote.cloudUpdatedAt)) ||
      !sameCalfContent(remote, calfRecordForCloud(record), true)) {
    throw new Error('子牛台帳の送信結果が一致しないため、端末の記録を保持しています。');
  }
  return changeMatchingAnimal('calves', context, record.id, record, {
    ...record, cloudUpdatedAt: remote.cloudUpdatedAt, cloudSyncPending: false,
    animalSyncOrigin: undefined, animalSyncBase: undefined, animalSyncAttempt: undefined,
    syncWarning: undefined,
  });
}

/** Runs inside the calves lock. A failed response never replaces the original local edit. */
async function sendSavedCalf(
  input: StoredCalf, context: AnimalSyncContext, remoteRecords?: CloudCalfRecord[], retrying = false,
): Promise<boolean> {
  assertAnimalSyncContext(context);
  assertRetryPage(retrying);
  let record = input;
  if (!isOwnedAnimalSyncPending(record, context)) return false;
  if (!sameAnimalSyncRecord(await getRecordById<StoredCalf>('calves', record.id), record)) return false;
  assertAnimalSyncContext(context);
  let stableId = calfSyncId(record);
  let createOnly = record.animalSyncBase === null;
  let ifMatch = record.animalSyncBase?.cloudUpdatedAt;
  const needsRead = remoteRecords !== undefined || Boolean(record.animalSyncAttempt) || !stableId ||
    (!createOnly && !ifMatch);
  if (needsRead) {
    const records = remoteRecords ?? await fetchCloudCalves(context);
    assertAnimalSyncContext(context);
    assertRetryPage(retrying);
    let matches = stableId ? records.filter(remote => remote.id === stableId) : [];
    if (!stableId && record.animalSyncBase) {
      matches = records.filter(remote => !remote.deletedAt && sameCalfContent(remote, record.animalSyncBase!.record));
      if (matches.length === 1) {
        stableId = matches[0].id;
        const identified = { ...record, syncRecordId: stableId };
        if (!await changeMatchingAnimal('calves', context, record.id, record, identified)) return false;
        record = identified;
      }
    }
    if (!stableId || matches.length > 1) return false;
    const remote = matches[0];
    if (!uniqueAnimalUid(records, { id: stableId, animalUid: record.animalUid }) ||
        (remote && !compatibleAnimalUid(record.animalUid, remote.animalUid))) return false;
    if (remote?.deletedAt) return false;
    if (remote && sameCalfContent(remote, calfRecordForCloud(record), true)) {
      return acknowledgeCalf(record, remote, context, retrying);
    }
    if (!remote) {
      if (!createOnly) return false;
    } else {
      if (!Number.isFinite(parseTimestamp(remote.cloudUpdatedAt))) return false;
      const previousAttemptArrived = record.animalSyncAttempt && sameCalfContent(remote, record.animalSyncAttempt, true);
      const baselineMatches = record.animalSyncBase && (
        record.animalSyncBase.cloudUpdatedAt
          ? remote.cloudUpdatedAt === record.animalSyncBase.cloudUpdatedAt
          : sameCalfContent(remote, record.animalSyncBase.record)
      );
      if (!previousAttemptArrived && !baselineMatches) return false;
      ifMatch = remote.cloudUpdatedAt;
      createOnly = false;
    }
  }
  if (!stableId || (!createOnly && !ifMatch)) return false;
  assertAnimalSyncContext(context);
  assertRetryPage(retrying);
  const sending: StoredCalf = { ...record, animalSyncAttempt: calfRecordForCloud(record) };
  if (!await changeMatchingAnimal('calves', context, record.id, record, sending)) return false;
  assertAnimalSyncContext(context);
  assertRetryPage(retrying);
  const remote = await syncCalfCreatedFromCalving(sending, { context, createOnly, ifMatch }) as CloudCalfRecord;
  return acknowledgeCalf(sending, remote, context, retrying);
}

/** Send a row already committed by a formal save, without saving it again or changing its date. */
export async function syncSavedCalfIfEnabled(
  record: CalfRecordForSync, context?: AnimalSyncContext,
): Promise<string | null> {
  const sync = async (captured: AnimalSyncContext) => {
    if (!captured.cloudEnabled) return null;
    try {
      return await sendSavedCalf(record as StoredCalf, captured) ? null : CALF_SYNC_PENDING;
    } catch (error) {
      assertAnimalSyncContext(captured);
      console.warn('子牛台帳は端末内に保存しましたが、クラウド同期を保留しています。', error);
      return error instanceof Error ? error.message : CALF_SYNC_PENDING;
    }
  };
  return context ? sync(context) : withAnimalSync('calves', sync);
}

export async function retryPendingCalfSync(): Promise<number> {
  if (!canRetryAnimalSyncOnPage(window.location.pathname)) return 0;
  return withAnimalSync('calves', async context => {
    if (!context.cloudEnabled || !context.token || !canRetryAnimalSyncOnPage(window.location.pathname)) return 0;
    const pending = (await getAllRecords<StoredCalf>('calves')).filter(record => isOwnedAnimalSyncPending(record, context));
    assertAnimalSyncContext(context);
    if (!pending.length) return recoverConfirmedPromotionStatus(context);
    const records = await fetchCloudCalves(context);
    assertRetryPage(true);
    let acknowledged = 0;
    for (const record of pending) {
      assertAnimalSyncContext(context);
      assertRetryPage(true);
      try { if (await sendSavedCalf(record, context, records, true)) acknowledged += 1; }
      catch (error) {
        assertAnimalSyncContext(context);
        assertRetryPage(true);
        console.warn('子牛台帳の再送を保留しています。', error);
      }
    }
    return acknowledged + await recoverConfirmedPromotionStatus(context);
  });
}

/** A confirmed cow is evidence of a completed formal promotion, even if the
 * source calf's final save was interrupted. Repair only from fresh, matching
 * cloud revisions, with no unresolved local edits, conflicting identities or
 * completed sale/lifecycle. The normal conditional PUT handles races.
 */
async function recoverConfirmedPromotionStatus(context: AnimalSyncContext): Promise<number> {
  if (!canRetryAnimalSyncOnPage(window.location.pathname)) return 0;
  const calves = await getAllRecords<StoredCalf>('calves');
  const cows = await getAllRecords<Cattle & StoredRecord & {syncId?:string;cloudUpdatedAt?:string;cloudSyncPending?:boolean;deletedAt?:string}>('cattle');
  assertAnimalSyncContext(context);
  const eligible = calves.filter(calf => calf.animalUid !== undefined && !calf.deletedAt &&
    calf.cloudSyncPending === false && Number.isFinite(parseTimestamp(calf.cloudUpdatedAt)) &&
    !calf.promotedCattleId && !calf.promotedAt && !isAnimalBreedingInactive(calf) &&
    (calf.managementStatus === '育成中' || calf.managementStatus === '繁殖候補として留保' || calf.managementStatus === '販売予定') &&
    cows.some(cow => cow.sourceCalfSyncId === promotionSourceSyncId(calf) && sameAnimalUid(cow.animalUid,calf.animalUid) &&
      cow.cloudSyncPending === false && !cow.deletedAt));
  if (!eligible.length) return 0;
  let count = 0;
  try {
    const [remoteCalves,remoteCows,sales] = await Promise.all([
      fetchCloudCalves(context),fetchSyncedCattleRecords(context),readCalfSaleEvidence(context),
    ]);
    assertAnimalSyncContext(context);
    assertRetryPage(true);
    if (sales === null) return 0;
    for (const calf of eligible) {
      if (sales.some(sale => matchesCompletedCalfSale(calf,sale))) continue;
      const candidates = cows.filter(cow => sameAnimalUid(cow.animalUid,calf.animalUid) ||
        cow.sourceCalfSyncId === promotionSourceSyncId(calf));
      if (candidates.length !== 1) continue;
      const cow = candidates[0];
      const proof = matchingPromotionSource(calves,cow);
      if (proof.conflict || proof.source?.id !== calf.id || cow.deletedAt || cow.cloudSyncPending !== false ||
          !cow.syncId || (cow.sourceCalfId !== undefined && cow.sourceCalfId !== calf.id)) continue;
      const matches = remoteCows.filter(row => row.id === cow.syncId || sameAnimalUid(row.animalUid,cow.animalUid) ||
        row.sourceCalfSyncId === cow.sourceCalfSyncId);
      const remoteCow = matches.length === 1 ? matches[0] : undefined;
      if (!remoteCow || remoteCow.deletedAt || remoteCow.id !== cow.syncId ||
          remoteCow.sourceCalfSyncId !== cow.sourceCalfSyncId || !sameAnimalUid(remoteCow.animalUid,cow.animalUid) ||
          remoteCow.cloudUpdatedAt !== cow.cloudUpdatedAt || !Number.isFinite(parseTimestamp(remoteCow.createdAt as string))) continue;
      const sourceMatches = remoteCalves.filter(row => row.id === calfSyncId(calf) || sameAnimalUid(row.animalUid,calf.animalUid));
      const remote = sourceMatches.length === 1 ? sourceMatches[0] : undefined;
      if (!remote || remote.deletedAt || remote.id !== calfSyncId(calf) ||
          !sameAnimalUid(remote.animalUid,calf.animalUid) || !sameCalfContent(remote,calfRecordForCloud(calf),true) ||
          remote.cloudUpdatedAt !== calf.cloudUpdatedAt) continue;
      const currentCow = await getRecordById('cattle',cow.id);
      assertAnimalSyncContext(context);
      assertRetryPage(true);
      if (!sameAnimalSyncRecord(currentCow,cow)) continue;
      const staged = prepareCalfSyncRecord({...calf, managementStatus:'牛台帳へ移行済み' as const,
        promotedCattleId:cow.id, promotedAt:remoteCow.createdAt as string,updatedAt:new Date().toISOString()},calf,context);
      if (!staged.animalSyncOrigin || !await changeMatchingAnimal('calves',context,calf.id,calf,staged)) continue;
      if (await sendSavedCalf(staged,context,remoteCalves,true)) count++;
    }
    await reconcileConfirmedPromotionLinks(context);
  } catch (error) {
    assertAnimalSyncContext(context);
    console.warn('牛台帳への移行完了の確認を保留しています。',error);
  }
  return count;
}

/**
 * Explicitly approved first upload for a legacy calf created before cloud sync.
 * Never infer a new cloud identity from an ear tag, birthday or mother name.
 * A calving-linked deterministic ID and a conflict-free cloud snapshot are required.
 */
export async function confirmLegacyCalfFirstSync(id: number): Promise<'synced' | 'conflict' | 'ineligible'> {
  return withAnimalSync('calves', async context => {
    assertAnimalSyncContext(context);
    if (!context.cloudEnabled || !context.token || !context.farmId || !context.userId) return 'ineligible';
    const source = await getRecordById<StoredCalf>('calves', id);
    assertAnimalSyncContext(context);
    if (!source || !source.cloudSyncPending || source.deletedAt ||
        source.animalSyncOrigin || source.animalSyncAttempt || source.animalSyncBase !== undefined ||
        source.cloudUpdatedAt || !String(source.calvingId || '').trim() ||
        (source.syncRecordId && source.syncRecordId !== `calving:${source.calvingId}`)) return 'ineligible';
    const stableId = `calving:${source.calvingId}`;
    const cloud = await fetchCloudCalves(context);
    assertAnimalSyncContext(context);
    const candidates = cloud.filter(remote => remote.id === stableId ||
      (!remote.deletedAt && sameStrongCalfIdentity(source, remote)));
    // A duplicate or a deleted tombstone must never be recreated by an old backup.
    if (candidates.length !== 0) return 'conflict';
    const prepared = prepareCalfSyncRecord<StoredCalf>(
      { ...source, syncRecordId: stableId }, undefined, context,
    );
    if (!prepared.animalSyncOrigin) return 'ineligible';
    // Persist the owned, create-only queue atomically before requesting PUT.
    if (!await changeMatchingAnimal('calves', context, id, source, prepared)) return 'conflict';
    // Failure retains the original data with a safe retryable queue.
    return await sendSavedCalf(prepared, context, cloud) ? 'synced' : 'conflict';
  });
}

export type CalfPendingDifference = {
  field: string;
  device: string;
  cloud: string;
};

export type CalfPendingDiagnosis = {
  summary: string;
  detail: string;
  differences?: CalfPendingDifference[];
  canReconcileMotherName?: boolean;
};

const calfDiffLabels: Record<string, string> = {
  name: '名号', calfNumber: '耳標番号', temporaryCalfNumber: '仮管理番号',
  identificationNumber: '個体識別番号', birthday: '生年月日', sex: '性別',
  motherName: '母牛', motherCowName: '母牛名',
  geneticMotherCowName: '遺伝的母牛', recipientCowName: '代理母',
  sireName: '父牛', breedingMethod: '繁殖方法', startWeight: '出生時体重',
  currentWeight: '現在体重', elapsedDays: '日齢', feedingMethod: '哺育方法',
  milkAmount: 'ミルク量', starterAmount: 'スターター量',
  weaningPlannedDate: '離乳予定日', weaningDate: '離乳日', weaningStatus: '離乳状態',
  weaningWeight: '離乳時体重', weaningStarterAmount: '離乳時スターター量',
  milkEndDate: 'ミルク終了日', motherSeparationDate: '母牛との分離日',
  managementStatus: '管理状態', note: '備考', createdAt: '登録日時', updatedAt: '更新日時',
  birthWeightKg: '出生時体重', calvingResult: '分娩結果', colostrumStatus: '初乳確認',
};

function readableCalfDiffValue(key: string, value: unknown): string {
  if (value === null || value === undefined || value === '') return '未登録';
  if (key === 'note') {
    const visible = String(value).split(/\r?\n/)
      .filter(line => !/^\s*(?:分娩記録ID|繁殖記録ID)\s*[:：]/.test(line)).join('\n').trim();
    return visible || '未登録';
  }
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean')
    return String(value);
  return '構造化された記録';
}

function comparePendingCalfFields(local: StoredCalf, remote: CloudCalfRecord): CalfPendingDifference[] {
  // Use precisely the same normalized comparison as sync acknowledgement.
  const device = calfContent(calfRecordForCloud(local), true);
  const cloud = calfContent(remote, true);
  const fields = new Set([...Object.keys(device), ...Object.keys(cloud)]);
  const differences: CalfPendingDifference[] = [];
  let hiddenCount = 0;
  for (const key of [...fields].sort()) {
    if (sameAnimalSyncRecord(device[key], cloud[key])) continue;
    const label = calfDiffLabels[key];
    if (!label) { hiddenCount += 1; continue; }
    differences.push({
      field: label,
      device: readableCalfDiffValue(key, device[key]),
      cloud: readableCalfDiffValue(key, cloud[key]),
    });
  }
  if (hiddenCount) differences.push({
    field: 'その他の保存項目',
    device: `${hiddenCount}項目に差があります`,
    cloud: '内部参照情報は表示しません',
  });
  return differences;
}

/**
 * Only a cloud-missing mother name and independent save timestamps may differ.
 * Never infer that a populated conflicting mother name is safe to overwrite.
 */
function canReconcilePendingMotherName(local: StoredCalf, remote: CloudCalfRecord): boolean {
  if (!local.cloudSyncPending || local.deletedAt || remote.deletedAt ||
      !calfSyncId(local) || calfSyncId(local) !== remote.id ||
      !Number.isFinite(parseTimestamp(remote.cloudUpdatedAt))) return false;
  const device = calfContent(calfRecordForCloud(local), true);
  const cloud = calfContent(remote, true);
  const missingMotherFields = (['motherName', 'motherCowName'] as const).filter(field =>
    String(device[field] || '').trim() && !String(cloud[field] || '').trim(),
  );
  if (!missingMotherFields.length) return false;
  for (const field of ['createdAt', 'updatedAt', ...missingMotherFields]) {
    delete device[field];
    delete cloud[field];
  }
  return sameAnimalSyncRecord(device, cloud);
}

export type CalfMotherReconciliationResult = 'synced' | 'conflict' | 'ineligible';

/**
 * Explicit opt-in, concurrency-safe repair for the single missing field.
 * Never erase a local pending original when a network or local race occurs.
 */
export async function reconcilePendingCalfMotherName(id: number): Promise<CalfMotherReconciliationResult> {
  return withAnimalSync('calves', async context => {
    if (!context.cloudEnabled || !context.token || !context.farmId || !context.userId) return 'ineligible';
    const local = await getRecordById<StoredCalf>('calves', id);
    assertAnimalSyncContext(context);
    if (!local?.cloudSyncPending) return 'ineligible';
    const cloud = await fetchCloudCalves(context);
    assertAnimalSyncContext(context);
    const stableId = calfSyncId(local);
    const matches = cloud.filter(remote => remote.id === stableId);
    const identityMatches = cloud.filter(remote => !remote.deletedAt && sameStrongCalfIdentity(local, remote));
    if (matches.length !== 1 || identityMatches.some(remote => remote.id !== stableId)) return 'conflict';
    const remote = matches[0];
    if (!canReconcilePendingMotherName(local, remote)) return 'conflict';
    if (!sameAnimalSyncRecord(await getRecordById<StoredCalf>('calves', id), local)) return 'conflict';
    const missingMotherFields = Object.fromEntries(
      (['motherName', 'motherCowName'] as const)
        .filter(field => String(local[field] || '').trim() && !String(remote[field] || '').trim())
        .map(field => [field, String(local[field]).trim()]),
    );
    const updatedAt = new Date(Math.max(Date.now(), (parseTimestamp(remote.updatedAt) || 0) + 1)).toISOString();
    const patched = await syncCalfCreatedFromCalving(
      { ...remote, ...missingMotherFields, id: local.id, syncRecordId: stableId, updatedAt },
      { context, ifMatch: remote.cloudUpdatedAt },
    ) as CloudCalfRecord;
    assertAnimalSyncContext(context);
    if (patched.id !== stableId || patched.deletedAt ||
        !Number.isFinite(parseTimestamp(patched.cloudUpdatedAt)) ||
        !sameCalfContent(patched, { ...remote, ...missingMotherFields, updatedAt }, true)) return 'conflict';
    // Keep the original timestamp and record fields in the local audit snapshot
    // while adopting the server-confirmed revision only after its ACK.
    const adopted = normalizeCloudCalf(patched, local.id, local);
    if (!await changeMatchingAnimal('calves', context, id, local, adopted)) return 'conflict';
    return 'synced';
  });
}

/**
 * Read-only diagnosis. Never label a row synced without a server ACK.
 * Cloud fetch failures are reported rather than silently treated as absence.
 */
export async function diagnosePendingCalfSync(id: number): Promise<CalfPendingDiagnosis> {
  return withAnimalSync('calves', async context => {
    if (!context.cloudEnabled) return { summary: 'クラウド対象外', detail: '現在のプランではクラウド同期が利用できません。' };
    const local = await getRecordById<StoredCalf>('calves', id);
    assertAnimalSyncContext(context);
    if (!local) return { summary: '記録なし', detail: 'この端末に子牛の記録が見つかりません。' };
    if (!local.cloudSyncPending) return { summary: '保留なし', detail: 'この端末では同期保留になっていません。' };
    if (!context.token || !context.farmId || !context.userId)
      return { summary: 'ログイン情報不足', detail: 'クラウドを照合できるログイン情報がありません。' };
    if (local.deletedAt) return { summary: '削除済み記録', detail: '削除済みの記録は自動送信しません。' };
    let cloud: CloudCalfRecord[];
    try { cloud = await fetchCloudCalves(context); }
    catch (error) {
      assertAnimalSyncContext(context);
      return { summary: 'クラウド照合失敗', detail: error instanceof Error ? error.message : 'クラウドから記録を取得できませんでした。' };
    }
    assertAnimalSyncContext(context);
    const stableId = calfSyncId(local);
    const matches = cloud.filter(remote => remote.id === stableId);
    const identityMatches = cloud.filter(remote => !remote.deletedAt && sameStrongCalfIdentity(local, remote));
    if (matches.length > 1 || identityMatches.some(remote => remote.id !== stableId))
      return { summary: '重複・競合の可能性', detail: '同じ個体と考えられる別のクラウド記録が見つかりました。自動登録を止めています。' };
    const exact = matches[0];
    if (exact?.deletedAt) return { summary: 'クラウド側で削除済み', detail: '削除済み記録があるため再登録を止めています。' };
    if (exact) {
      if (sameCalfContent(exact, calfRecordForCloud(local), true))
        return { summary: '内容一致・確認待ち', detail: '保存内容は一致しています。クラウドの更新情報や同期確認状態を確認してください。' };
      return { summary: 'クラウドと内容不一致', detail: '端末とクラウドの記録が異なります。どちらも自動上書きしません。', differences: comparePendingCalfFields(local, exact), canReconcileMotherName: canReconcilePendingMotherName(local, exact) };
    }
    if (isOwnedAnimalSyncPending(local, context))
      return { summary: '送信再試行待ち', detail: 'この端末に再送可能な記録があります。自動再送の成功をまだ確認できていません。' };
    const eligibleLegacy = Boolean(local.calvingId) && !local.animalSyncOrigin &&
      !local.animalSyncAttempt && local.animalSyncBase === undefined && !local.cloudUpdatedAt &&
      (!local.syncRecordId || local.syncRecordId === `calving:${local.calvingId}`);
    if (eligibleLegacy)
      return { summary: '初回クラウド登録待ち', detail: 'この端末の子牛はクラウド未登録です。重複確認後に初回同期を操作できます。' };
    return { summary: '自動送信の対象外', detail: stableId
      ? 'クラウドに同じ保存IDがなく、この端末から安全に送信できる条件を満たしていません。'
      : 'クラウドへの保存IDを特定できないため、自動登録を止めています。' };
  });
}

async function syncCalfDeletionToCloud(record: StoredCalf, context: AnimalSyncContext) {
  const stableId = calfSyncId(record);
  if (!stableId) throw new Error('同期先の子牛を特定できないため、削除を保留しました。端末の記録は保持されています。');
  const records = await fetchCloudCalves(context);
  const matches = records.filter(remote => remote.id === stableId);
  if (matches.length > 1) throw new Error('同期先の子牛が複数あるため、削除を保留しました。');
  const remote = matches[0];
  if (!uniqueAnimalUid(records, { id: stableId, animalUid: record.animalUid }) ||
      (remote && !compatibleAnimalUid(record.animalUid, remote.animalUid))) {
    throw new Error('個体共通IDが一致しないため削除を保留しました。');
  }
  if (remote?.deletedAt) return;
  let ifMatch: string | undefined;
  if (remote) {
    ifMatch = remote.cloudUpdatedAt;
    if (!Number.isFinite(parseTimestamp(ifMatch))) throw new Error('同期先の更新状態を確認できないため、削除を保留しました。');
    const base = record.animalSyncBase;
    const knownRevision = record.cloudUpdatedAt || base?.cloudUpdatedAt;
    const matchesKnown = knownRevision ? knownRevision === ifMatch : sameCalfContent(remote, record);
    const ownAttempt = isOwnedAnimalSyncPending(record, context) && record.animalSyncAttempt &&
      sameCalfContent(remote, record.animalSyncAttempt, true);
    if (!matchesKnown && !ownAttempt) throw new Error('別の端末で子牛が更新されているため、削除を保留しました。');
  }
  assertAnimalSyncContext(context);
  await withAnimalSyncRequest(async signal => {
    const headers: Record<string, string> = { Authorization: `Bearer ${context.token}` };
    if (ifMatch) headers['If-Match'] = JSON.stringify(ifMatch);
    const response = await fetch(`/api/calves/record-sync/${encodeURIComponent(stableId)}`, {
      method: 'DELETE', headers, signal,
    });
    if (!response.ok) throw new Error(await readCloudSyncError(response));
    const deleted = await response.json() as CloudCalfRecord;
    if (deleted?.id !== stableId || !Number.isFinite(parseTimestamp(deleted.deletedAt))) throw new Error('子牛の削除結果を確認できないため、端末の記録を保持しています。');
    assertAnimalSyncContext(context);
  });
}

function normalizeCloudCalf(record: CloudCalfRecord, id: number, local?: StoredCalf): StoredCalf {
  const birthday = String(record.birthday || record.birthDate || '');
  const motherName = String(record.motherName || record.motherCowName || '');
  const note = record.note !== undefined
    ? String(record.note)
    : String(record.memo || '');

  return {
    ...record,
    ...(local?.animalUid !== undefined ? { animalUid: local.animalUid } : {}),
    id,
    syncRecordId: String(record.id || ''),
    calfNumber: String(record.calfNumber || record.earTag || ''),
    temporaryCalfNumber: record.temporaryCalfNumber,
    identificationNumber: String(record.identificationNumber || ''),
    name: String(record.name ?? ''),
    birthday,
    birthDate: birthday,
    sex: String(record.sex || '不明'),
    motherName,
    motherCowId: record.motherCowId,
    motherCowName: record.motherCowName,
    breedingMethod: record.breedingMethod,
    geneticMotherCowId: record.geneticMotherCowId,
    geneticMotherCowName: record.geneticMotherCowName,
    recipientCowId: record.recipientCowId,
    recipientCowName: record.recipientCowName,
    sireName: record.sireName,
    startWeight: Number(record.startWeight || 0),
    currentWeight: Number(record.currentWeight || 0),
    elapsedDays: Number(record.elapsedDays || 0),
    milkAmount: Number(record.milkAmount || 0),
    starterAmount: Number(record.starterAmount || 0),
    feedingMethod: record.feedingMethod || '人工哺育',
    weaningPlannedDate: String(record.weaningPlannedDate || ''),
    weaningDate: String(record.weaningDate || ''),
    weaningStatus: record.weaningStatus || '離乳前',
    weaningWeight: Number(record.weaningWeight || 0),
    weaningStarterAmount: Number(record.weaningStarterAmount || 0),
    milkEndDate: String(record.milkEndDate || ''),
    motherSeparationDate: String(record.motherSeparationDate || ''),
    managementStatus: record.managementStatus || '育成中',
    // Destination cattle IDs differ across devices. Preserve only this device's verified link.
    promotedCattleId: local?.promotedCattleId,
    promotedAt: record.promotedAt,
    note,
    memo: note,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    cloudUpdatedAt: record.cloudUpdatedAt,
    calvingId: record.calvingId,
    cloudSyncPending: false,
    animalSyncOrigin: undefined, animalSyncBase: undefined, animalSyncAttempt: undefined, syncWarning: undefined,
  };
}

function fallbackKey(record: { birthday?: string; birthDate?: string; motherName?: string; motherCowName?: string; sex?: string }) {
  return `${record.birthday || record.birthDate || ''}|${record.motherName || record.motherCowName || ''}|${record.sex || ''}`;
}

function calfIdentificationConflicts(local: Partial<StoredCalf>, cloud: CloudCalfRecord) {
  const left = String(local.identificationNumber || '').trim();
  const right = String(cloud.identificationNumber || '').trim();
  return Boolean(left && right && left !== right);
}

function sameFormalCalfNumber(local: Partial<StoredCalf>, cloud: CloudCalfRecord) {
  const localNumber = String(local.calfNumber || local.earTag || '').trim();
  return Boolean(localNumber && !localNumber.startsWith('TEMP-') &&
    localNumber === String(cloud.calfNumber || cloud.earTag || '').trim());
}

function sameStrongCalfIdentity(local: Partial<StoredCalf>, cloud: CloudCalfRecord) {
  if (calfIdentificationConflicts(local, cloud)) return false;
  const localCalving = String(local.calvingId || '');
  const identification = String(local.identificationNumber || '').trim();
  return Boolean((localCalving && localCalving === String(cloud.calvingId || '')) ||
    (identification && identification === String(cloud.identificationNumber || '').trim()) ||
    sameFormalCalfNumber(local, cloud));
}

async function pullCalfChangesFromCloud(context: AnimalSyncContext): Promise<number> {
  if (!context.cloudEnabled || !context.token) return 0;
  let localRecords = await getAllRecords<StoredCalf>('calves');
  assertAnimalSyncContext(context);
  // Keep the pre-request originals so a concurrent edit/deletion cannot become
  // an apparent missing row that is reinserted by this older GET response.
  const cloudRecords = await fetchCloudCalves(context);
  let nextId = localRecords.reduce((max, item) => Math.max(max, Number(item.id) || 0), 0) + 1;
  let applied = 0;

  for (const remote of cloudRecords) {
    assertAnimalSyncContext(context);
    if (cloudRecords.filter(item => item.id === remote.id).length !== 1 || !uniqueAnimalUid(cloudRecords, remote)) continue;
    const exactMatches = localRecords.filter(item => calfSyncId(item) === remote.id);
    if (exactMatches.length > 1) continue;
    let local = exactMatches[0];
    if (!local && !remote.deletedAt) {
      // An old ear tag alone must not attach another animal's stable ID. Do not
      // insert a second row either: list deduplication would hide this conflict.
      if (localRecords.some(item => !calfSyncId(item) && sameFormalCalfNumber(item, remote) &&
          calfIdentificationConflicts(item, remote))) continue;
      const legacy = localRecords.filter(item => !calfSyncId(item) && sameStrongCalfIdentity(item, remote));
      if (legacy.length > 1) continue;
      local = legacy[0];
    }
    // UID-bearing records must match the original sync ID as well as the UID.
    // Names, tags and device-local IDs are not sufficient for UID adoption.
    if (local && (!compatibleAnimalUid(local.animalUid, remote.animalUid) ||
        (remote.animalUid !== undefined && calfSyncId(local) !== remote.id))) continue;
    if (localRecords.some(item => item.id !== local?.id &&
        (sameAnimalUid(item.animalUid, remote.animalUid) ||
         ((item.animalUid !== undefined || remote.animalUid !== undefined) &&
          sameStrongCalfIdentity(item, remote))))) continue;
    // A pending record must not be overwritten by a cloud read. It may be
    // acknowledged only when the SAME stable cloud ID carries the exact saved
    // content (including updatedAt), with a valid server revision. This also
    // resolves restored/copied queues that have no automatic retry ownership.
    if (local && hasUnconfirmedCalfChanges(local)) {
      if (local.cloudSyncPending === true && !remote.deletedAt &&
          calfSyncId(local) === remote.id &&
          Number.isFinite(parseTimestamp(remote.cloudUpdatedAt)) &&
          sameCalfContent(remote, calfRecordForCloud(local), true)) {
        const confirmed: StoredCalf = {
          ...local, cloudUpdatedAt: remote.cloudUpdatedAt, cloudSyncPending: false,
          animalSyncOrigin: undefined, animalSyncBase: undefined,
          animalSyncAttempt: undefined, syncWarning: undefined,
        };
        if (await changeMatchingAnimal('calves', context, local.id, local, confirmed)) {
          localRecords = localRecords.map(item => item.id === local!.id ? confirmed : item);
          applied += 1;
        }
      }
      continue;
    }
    if (remote.deletedAt) {
      if (!local) continue;
      const deletedTime = parseTimestamp(remote.deletedAt || remote.updatedAt);
      const localTime = parseTimestamp(local.updatedAt);
      const remoteRevision = parseTimestamp(remote.cloudUpdatedAt);
      const localRevision = parseTimestamp(local.cloudUpdatedAt);
      if (!Number.isFinite(deletedTime) || (Number.isFinite(localTime) && localTime > deletedTime) ||
          (Number.isFinite(localRevision) && (!Number.isFinite(remoteRevision) || remoteRevision < localRevision))) continue;
      if (await deleteMatchingUnsharedCalf(context, local.id, local)) {
        localRecords = localRecords.filter(item => item.id !== local.id);
        applied += 1;
      }
      continue;
    }
    if (local) {
      const localTime = parseTimestamp(local.updatedAt);
      const remoteTime = parseTimestamp(remote.updatedAt);
      if (Number.isFinite(localTime) && Number.isFinite(remoteTime) && localTime > remoteTime) continue;
      if (!cloudRecordIsNewer(remote, local)) {
        if (!local.syncRecordId && sameCalfContent(local, remote)) {
          const identified = { ...local, syncRecordId: remote.id };
          if (await changeMatchingAnimal('calves', context, local.id, local, identified)) {
            localRecords = localRecords.map(item => item.id === local.id ? identified : item);
          }
        }
        continue;
      }
    }
    if (local) {
      const imported = normalizeCloudCalf(remote, local.id, local);
      if (await changeMatchingAnimal('calves', context, imported.id, local, imported)) {
        localRecords = localRecords.map(item => item.id === local.id ? imported : item);
        applied += 1;
      }
      continue;
    }

    // A different tab may have assigned the next local numeric ID while the
    // cloud GET was in flight. Never overwrite its calf. Recheck actual rows
    // and retry a fresh *local* ID; the remote stable ID remains unchanged.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const imported = normalizeCloudCalf(remote, nextId++, undefined);
      if (await changeMatchingAnimal('calves', context, imported.id, undefined, imported)) {
        localRecords = [...localRecords, imported];
        applied += 1;
        break;
      }
      const latest = await getAllRecords<StoredCalf>('calves');
      assertAnimalSyncContext(context);
      // Another tab may have imported this same cloud animal already.
      // Do not create a second original or adopt an ambiguous identity.
      if (latest.some(item => calfSyncId(item) === remote.id) ||
          latest.some(item => sameAnimalUid(item.animalUid, remote.animalUid) || sameStrongCalfIdentity(item, remote))) break;
      nextId = Math.max(nextId, ...latest.map(item => (Number(item.id) || 0) + 1));
    }
  }
  await reconcileConfirmedPromotionLinks(context);
  return applied;
}

async function validateCalfUniqueness(input: CalfInput, currentId?: number) {
  const calves = await getAllRecords<StoredCalf>('calves');

  const duplicateEarTag = calves.find(
    (item) =>
      item.id !== currentId &&
      String(item.calfNumber || '').trim() === input.calfNumber,
  );
  if (duplicateEarTag) {
    throw new Error(`耳標番号「${input.calfNumber}」はすでに子牛台帳へ登録されています。`);
  }

  if (input.identificationNumber) {
    const duplicateIdentificationNumber = calves.find(
      (item) =>
        item.id !== currentId &&
        String(item.identificationNumber ?? '').trim() === input.identificationNumber,
    );
    if (duplicateIdentificationNumber) {
      throw new Error(
        `個体識別番号「${input.identificationNumber}」はすでに子牛台帳へ登録されています。`,
      );
    }
  }
}

function dedupeLocalCalfList(records: StoredCalf[]): StoredCalf[] {
  const groups: StoredCalf[][] = [];

  const strongIdentity = (record: StoredCalf) => {
    const calvingId = String(record.calvingId || '').trim();
    const identificationNumber = String(record.identificationNumber || '').trim();
    const calfNumber = String(record.calfNumber || record.earTag || '').trim();
    return {
      calvingId,
      identificationNumber,
      calfNumber: calfNumber && !calfNumber.startsWith('TEMP-') ? calfNumber : '',
    };
  };

  const sameCalf = (a: StoredCalf, b: StoredCalf) => {
    const left = strongIdentity(a);
    const right = strongIdentity(b);
    return Boolean(
      (left.calvingId && left.calvingId === right.calvingId) ||
      (left.identificationNumber && left.identificationNumber === right.identificationNumber) ||
      (left.calfNumber && left.calfNumber === right.calfNumber),
    );
  };

  for (const record of records) {
    const matchingIndexes = groups
      .map((group, index) => group.some((item) => sameCalf(item, record)) ? index : -1)
      .filter((index) => index >= 0);

    if (matchingIndexes.length === 0) {
      groups.push([record]);
      continue;
    }

    const firstIndex = matchingIndexes[0];
    groups[firstIndex].push(record);

    for (let i = matchingIndexes.length - 1; i >= 1; i -= 1) {
      const mergeIndex = matchingIndexes[i];
      groups[firstIndex].push(...groups[mergeIndex]);
      groups.splice(mergeIndex, 1);
    }
  }

  return groups.flatMap((group) => group.some(record => record.cloudSyncPending)
    ? group.filter(record => record.cloudSyncPending)
    : [group.reduce((latest, record) => {
      const recordUpdatedAt = parseTimestamp(record.updatedAt);
      const latestUpdatedAt = parseTimestamp(latest.updatedAt);
      if (Number.isNaN(latestUpdatedAt)) return record;
      if (Number.isNaN(recordUpdatedAt)) return latest;
      return recordUpdatedAt > latestUpdatedAt ? record : latest;
    })],
  );
}

// A successful read of the sale ledger is required before ignoring a legacy sold flag.
// Cloud accounts must first confirm the ledger; offline failures keep the last-known status.
async function readCalfSaleEvidence(context: AnimalSyncContext): Promise<SoldCalfViewSale[] | null> {
  try {
    if (context.cloudEnabled) await getSalesList({ requireCloudSync: true });
    const sales = await getAllRecords<SoldCalfViewSale & { id: string }>('sales');
    assertAnimalSyncContext(context);
    return sales;
  } catch {
    assertAnimalSyncContext(context);
    return null;
  }
}
async function withEffectiveCalfStatuses<T extends Calf>(rows: T[], context: AnimalSyncContext): Promise<T[]> {
  const sales = await readCalfSaleEvidence(context);
  return rows.map(row => effectiveCalfStatus(row, sales));
}

export async function getCalfList(options: {requireCloudSync?: boolean} = {}) {
  return withAnimalSync('calves', async context => {
    try {
      if (options.requireCloudSync && context.cloudEnabled && !context.token) throw new Error('ログインが必要です。');
      await pullCalfChangesFromCloud(context); }
    catch (error) {
      assertAnimalSyncContext(context);
      if (options.requireCloudSync) throw error;
      console.warn('子牛台帳のクラウド取り込みをスキップしました', error);
    }
    const records = await getAllRecords<StoredCalf>('calves');
    assertAnimalSyncContext(context);
    return withEffectiveCalfStatuses(dedupeLocalCalfList(records), context);
  });
}

export async function getCalfListForHomeSummary(): Promise<Calf[]> {
  return withAnimalSync('calves', async context => {
  const local = await getAllRecords<StoredCalf>('calves');
  assertAnimalSyncContext(context);
  if (!context.cloudEnabled || !context.token) return withEffectiveCalfStatuses(dedupeLocalCalfList(local), context);
  try {
    const cloudRecords = await fetchCloudCalves(context);
    const pending = local.filter(hasUnconfirmedCalfChanges);
    const activeCloudRecords = cloudRecords.filter((record) => !record.deletedAt);
    const groups: CloudCalfRecord[][] = [];

    const identityValues = (record: CloudCalfRecord) => {
      const calvingId = String(record.calvingId || '').trim();
      const identificationNumber = String(record.identificationNumber || '').trim();
      const calfNumber = String(record.calfNumber || record.earTag || '').trim();
      const fallback = fallbackKey(record);
      return {
        calvingId,
        identificationNumber,
        calfNumber: calfNumber && !calfNumber.startsWith('TEMP-') ? calfNumber : '',
        fallback,
      };
    };

    const sameCalf = (a: CloudCalfRecord, b: CloudCalfRecord) => {
      const left = identityValues(a);
      const right = identityValues(b);
      return Boolean(
        (left.calvingId && left.calvingId === right.calvingId) ||
        (left.identificationNumber && left.identificationNumber === right.identificationNumber) ||
        (left.calfNumber && left.calfNumber === right.calfNumber) ||
        (left.fallback && left.fallback === right.fallback),
      );
    };

    for (const record of activeCloudRecords) {
      const matchingIndexes = groups
        .map((group, index) => group.some((item) => sameCalf(item, record)) ? index : -1)
        .filter((index) => index >= 0);

      if (matchingIndexes.length === 0) {
        groups.push([record]);
        continue;
      }

      const firstIndex = matchingIndexes[0];
      groups[firstIndex].push(record);

      for (let i = matchingIndexes.length - 1; i >= 1; i -= 1) {
        const mergeIndex = matchingIndexes[i];
        groups[firstIndex].push(...groups[mergeIndex]);
        groups.splice(mergeIndex, 1);
      }
    }

    const visibleCloud = groups
      .map((group) => group.reduce((latest, record) =>
        cloudRecordIsNewer(record, normalizeCloudCalf(latest, 1)) ? record : latest
      ))
      .filter(record => !pending.some(item => calfSyncId(item) === record.id ||
        (!calfSyncId(item) && sameStrongCalfIdentity(item, record))))
      .map((record, index) => normalizeCloudCalf(record, index + 1));
    assertAnimalSyncContext(context);
    return withEffectiveCalfStatuses([...visibleCloud, ...pending], context);
  } catch (error) {
    assertAnimalSyncContext(context);
    console.warn('ホームの子牛集計は端末内データへフォールバックしました', error);
    return withEffectiveCalfStatuses(dedupeLocalCalfList(local), context);
  }
  });
}

export async function getCalf(id: string) {
  const context = getAnimalSyncContext();
  const numericId = parseCalfId(id);
  const calf = await getRecordById<StoredCalf>('calves', numericId);
  assertAnimalSyncContext(context);
  if (!calf) throw new Error('指定された子牛が見つかりません。');
  return effectiveCalfStatus(calf, await readCalfSaleEvidence(context));
}

async function saveAndSyncCalf(next: StoredCalf, previous: StoredCalf | undefined, context: AnimalSyncContext) {
  assertAnimalSyncContext(context);
  const now = new Date().toISOString();
  const saved = prepareCalfSyncRecord({
    ...next, ...(isAnimalDeceased(next) ? { managementStatus: '死亡・その他' as const } : {}),
    createdAt: previous?.createdAt || next.createdAt || now, updatedAt: now,
  }, previous, context);
  if (!await changeMatchingAnimal('calves', context, saved.id, previous, saved)) {
    throw new Error('子牛の記録が変更されたため、保存を中止しました。画面を開き直してください。');
  }
  const syncWarning = await syncSavedCalfIfEnabled(saved, context);
  const current = await getRecordById<StoredCalf>('calves', saved.id);
  assertAnimalSyncContext(context);
  return { ...(current ?? saved), syncWarning };
}

// The optional token belongs to one form submission, not to the animal's attributes.
// Reuse it on retry, but generate a new token for a distinct animal (including twins).
export async function createCalf(input: CalfInput, submissionId?: string) {
  const stableSyncId = submissionId
    ? `manual-calf:${submissionId}`
    : `manual-calf:${crypto.randomUUID()}`;
  return withAnimalSync('calves', async context => {
    if (input.managementStatus === '牛台帳へ移行済み') throw new Error('牛台帳への移行は正式な移行操作から行ってください。');
    if (input.managementStatus === '販売済み') throw new Error('販売済みは出荷・販売記録から登録してください。');
    const normalized = normalizeInput(input);
    const calves = await getAllRecords<StoredCalf>('calves');
    assertAnimalSyncContext(context);
    const alreadySaved = calves.find(item => item.syncRecordId === stableSyncId);
    if (alreadySaved) {
      // A repeated operation must not overwrite a previously saved original.
      // This also handles a failed cloud acknowledgement after local persistence.
      return alreadySaved;
    }
    const nextId = calves.reduce((max, item) => Math.max(max, Number(item.id) || 0), 0) + 1;
    const temporaryCalfNumber = normalized.calfNumber ? undefined : `TEMP-MANUAL-${nextId}`;
    const prepared: CalfInput = {
      ...normalized, calfNumber: normalized.calfNumber || temporaryCalfNumber || '',
    };
    await validateCalfUniqueness(prepared);
    return saveAndSyncCalf({
      id: nextId, ...prepared, temporaryCalfNumber, syncRecordId: stableSyncId,
      animalUid: crypto.randomUUID(),
    }, undefined, context);
  });
}

async function editCalf(id: string, edit: (existing: StoredCalf) => Promise<StoredCalf>) {
  return withAnimalSync('calves', async context => {
    const numericId = parseCalfId(id);
    const existing = await getRecordById<StoredCalf>('calves', numericId);
    assertAnimalSyncContext(context);
    if (!existing) throw new Error('更新対象の子牛が見つかりません。');
    const next = await edit(existing);
    assertAnimalSyncContext(context);
    if (next === existing) return existing;
    return saveAndSyncCalf(next, existing, context);
  });
}

export async function updateCalf(id: string, input: CalfInput, options?: { preserveSoldStatus?: boolean }) {
  return editCalf(id, async existing => {
    if (existing.animalUid !== undefined &&
        (existing.managementStatus === '牛台帳へ移行済み') !== (input.managementStatus === '牛台帳へ移行済み')) {
      throw new Error('牛台帳への移行状態は編集画面から変更できません。');
    }
    if (options?.preserveSoldStatus || input.managementStatus === '販売済み') {
      const sales = await getAllRecords<SoldCalfViewSale & { id: string }>('sales');
      if (!sales.some(sale => matchesCompletedCalfSale(existing, sale))) {
        throw new Error('販売済みは出荷・販売記録から登録してください。');
      }
    }
    const normalized = normalizeInput(options?.preserveSoldStatus ? { ...input, managementStatus: '販売済み' } : input);
    await validateCalfUniqueness(normalized, existing.id);
    return { ...existing, ...normalized, animalUid: existing.animalUid, memo: normalized.note, id: existing.id };
  });
}

/**
 * Edit only feeding and weaning fields on the existing calf.
 * The calf's ear tag, registration number, parents and stable sync identity
 * must never be re-submitted or revalidated for a feeding-only change.
 * The existing editCalf transaction still checks the record before saving.
 */
export type CalfFeedingWeaningInput = Pick<CalfInput,
  'feedingMethod' | 'weaningStatus' | 'weaningDate' | 'weaningWeight' |
  'weaningStarterAmount' | 'milkAmount' | 'starterAmount' | 'milkEndDate' |
  'motherSeparationDate'
>;

export async function updateCalfFeedingWeaning(id: string, input: CalfFeedingWeaningInput) {
  return observeUsageSave(async () => {
  if (input.weaningStatus === '離乳済み' && !input.weaningDate) {
    throw new Error('離乳済みにする場合は、実際の離乳日を入力してください。');
  }
  const weaningDate = input.weaningStatus === '離乳前' ? '' : input.weaningDate;
  return editCalf(id, async existing => ({
    ...existing,
    feedingMethod: input.feedingMethod,
    weaningStatus: input.weaningStatus,
    weaningDate,
    weaningWeight: input.weaningWeight,
    weaningStarterAmount: input.weaningStarterAmount,
    milkAmount: input.milkAmount,
    starterAmount: input.starterAmount,
    milkEndDate: input.milkEndDate,
    motherSeparationDate: input.motherSeparationDate ?? '',
  }));
  });
}

/** Lifecycle and the legacy calf status commit in the same source transaction. */
export async function updateCalfLifecycle(
  id: string, change: AnimalLifecycleChange, expectedLifecycle?: AnimalLifecycle, expectedAnimal?: AnimalLifecycleIdentity,
) {
  return withAnimalSync('calves', async context => {
    const existing = await getRecordById<StoredCalf>('calves', parseCalfId(id));
    assertAnimalSyncContext(context);
    if (!existing || existing.deletedAt) throw new Error('記録する子牛が見つかりません。対象の牛を選び直してください。');
    const effective = effectiveCalfStatus(existing, await readCalfSaleEvidence(context));
    if (effective.managementStatus === '販売済み' || existing.managementStatus === '牛台帳へ移行済み' || existing.promotedCattleId) {
      throw new Error('販売済み・牛台帳へ移行済みの子牛には、死亡・廃用を登録できません。最新の台帳を確認してください。');
    }
    assertAnimalLifecycleIdentity(existing, expectedAnimal);
    const lifecycle = applyAnimalLifecycleChange(existing, change, expectedLifecycle);
    const correctStatus = change.type !== 'death' || existing.managementStatus === '死亡・その他';
    if (lifecycle === existing.lifecycle && correctStatus) {
      if (!context.cloudEnabled || !existing.cloudSyncPending) return existing;
      if (isOwnedAnimalSyncPending(existing, context)) {
        const syncWarning = await syncSavedCalfIfEnabled(existing, context);
        const current = await getRecordById<StoredCalf>('calves', existing.id);
        assertAnimalSyncContext(context);
        return { ...(current ?? existing), syncWarning };
      }
    }
    return saveAndSyncCalf({ ...existing, lifecycle,
      ...(change.type === 'death' ? { managementStatus: '死亡・その他' as const } : {}) }, existing, context);
  });
}

export async function markCalfSold(id: string): Promise<Calf> {
  return editCalf(id, async existing => {
    const [calves, sales] = await Promise.all([
      getAllRecords<StoredCalf>('calves'), getAllRecords<SoldCalfViewSale & { id: string }>('sales'),
    ]);
    // A stale/reused local ID must never change another calf's status.
    if (!uniqueCompletedCalfSale(existing, calves, sales) || existing.managementStatus === '販売済み' ||
        isAnimalDeceased(existing) || existing.promotedCattleId || existing.managementStatus === '牛台帳へ移行済み') return existing;
    return { ...existing, managementStatus: '販売済み' };
  });
}

export async function resetCalfSoldStatus(id: string): Promise<Calf> {
  return editCalf(id, async existing => {
    const sales = await getAllRecords<SoldCalfViewSale & { id: string }>('sales');
    return existing.managementStatus !== '販売済み' || sales.some(sale => matchesCompletedCalfSale(existing, sale)) ? existing :
      { ...existing, managementStatus: '育成中' };
  });
}

export async function registerCalfEarTag(id: string, earTag: string): Promise<Calf> {
  return editCalf(id, async existing => {
    const normalizedEarTag = earTag.trim();
    if (!normalizedEarTag) throw new Error('正式な耳標番号を入力してください。');
    if (normalizedEarTag.startsWith('TEMP-')) throw new Error('仮管理番号ではなく、正式な耳標番号を入力してください。');
    const calves = await getAllRecords<StoredCalf>('calves');
    if (calves.some(item => item.id !== existing.id && String(item.calfNumber || '').trim() === normalizedEarTag)) {
      throw new Error(`耳標番号「${normalizedEarTag}」はすでに子牛台帳へ登録されています。`);
    }
    return {
      ...existing, calfNumber: normalizedEarTag,
      temporaryCalfNumber: existing.temporaryCalfNumber ||
        (String(existing.calfNumber || '').startsWith('TEMP-') ? existing.calfNumber : undefined),
    };
  });
}

export async function registerCalfName(id: string, name: string): Promise<Calf> {
  return editCalf(id, async existing => {
    const normalizedName = name.trim();
    if (!normalizedName) throw new Error('名号を入力してください。');
    return { ...existing, name: normalizedName };
  });
}

export async function promoteCalf(id: string): Promise<Cattle> {
  const captured = getAnimalSyncContext();
  const calf = await getRecordById<StoredCalf>('calves', parseCalfId(id));
  assertAnimalSyncContext(captured);
  if (!calf) throw new Error('指定された子牛が見つかりません。');
  if (isAnimalBreedingInactive(calf)) throw new Error('死亡・廃用が登録された子牛は、繁殖用の牛台帳へ移行できません。');
  if (calf.promotedCattleId || calf.managementStatus === '牛台帳へ移行済み') throw new Error('この子牛はすでに牛台帳へ移行済みです。');
  if (!calf.calfNumber || calf.calfNumber.startsWith('TEMP-')) {
    throw new Error('牛台帳へ移行する前に、正式な耳標番号を登録してください。');
  }
  // Cost lookup can wait on other services. Do not block every calf operation
  // while it runs; recheck the captured farm and source row before promotion.
  const acquisitionCost = await getRetainedCalfProductionCost(calf.id);
  assertAnimalSyncContext(captured);
  return withAnimalSync('calves', async context => {
    assertAnimalSyncContext(captured);
    const current = await getRecordById<StoredCalf>('calves', calf.id);
    assertAnimalSyncContext(captured);
    if (!sameAnimalSyncRecord(current, calf)) {
      throw new Error('子牛の記録が変更されたため、牛台帳への移行を中止しました。最新の記録を確認してください。');
    }
    const retainedAt = new Date().toISOString();
    // The cattle row may already exist after a previously interrupted promotion.
    // Only an explicit sourceCalfId and matching immutable identity can resume;
    // never create a second cow or silently merge an ambiguous old record.
    const existingCattle = await getCattleList();
    assertAnimalSyncContext(context);
    const resumable = findResumableCalfPromotion(calf, existingCattle);
    if (!resumable && existingCattle.some(cow => !('deletedAt' in cow && cow.deletedAt) &&
      String(cow.sourceCalfId ?? '') === String(calf.id))) {
      throw new Error('移行元の子牛に紐づく牛台帳が見つかりましたが、識別情報を安全に確認できません。牛を二重登録せず元の台帳を確認してください。');
    }
    const cattleInput = {
      earTag: calf.calfNumber, identificationNumber: calf.identificationNumber ?? '', name: calf.name,
      birthday: calf.birthday, sex: normalizeCattleSex(calf.sex), sire: calf.sireName || '',
      dam: calf.geneticMotherCowName || calf.motherName, parity: 0, blvStatus: '未検査', stage: '育成牛',
      sourceCalfId: calf.id, acquisitionMethod: 'retained', acquisitionDate: retainedAt.slice(0, 10),
      acquisitionCost, note: calf.note,
    } as const;
    const cattle = resumable ?? await (calf.animalUid === undefined ? createCattle(cattleInput) : createCattle(cattleInput, calf.animalUid));
    assertAnimalSyncContext(context);
    const savedCalf = await saveAndSyncCalf({
      ...calf, managementStatus: '牛台帳へ移行済み', promotedCattleId: cattle.id, promotedAt: retainedAt,
    }, calf, context);
    // The calf and cattle may now be saved on this device even when the paid
    // cloud ACK is unconfirmed. Surface that status; never claim full sync.
    return savedCalf.syncWarning ? { ...cattle, calfSyncWarning: savedCalf.syncWarning } : cattle;
  });
}

export async function deleteCalf(id: number) {
  return withAnimalSync('calves', async context => {
    const existing = await getRecordById<StoredCalf>('calves', id);
    assertAnimalSyncContext(context);
    if (!existing) return;
    const sales = await getAllRecords<SoldCalfViewSale & { id: string }>('sales');
    assertAnimalSyncContext(context);
    if (sales.some(sale => matchesCompletedCalfSale(existing, sale))) {
      throw new Error('販売記録がある子牛は削除できません。');
    }
    // Issue #947: never delete either side of a duplicate calving linkage
    // through ordinary calf-list deletion. The correct original and all
    // indirect references must be reviewed before any separate repair flow.
    const calvingId = String(existing.calvingId || '').trim();
    if (calvingId) {
      const originals = await getAllRecords<StoredCalf>('calves');
      assertAnimalSyncContext(context);
      if (originals.some(row => row.id !== existing.id &&
          String(row.calvingId || '').trim() === calvingId)) {
        throw new Error('同じ分娩記録に紐づく子牛が複数あります。関連履歴の確認が終わるまで削除できません。');
      }
    }
    if (existing.animalUid !== undefined && (existing.managementStatus === '牛台帳へ移行済み' ||
        (await getAllRecords<Cattle>('cattle')).some(cow => sameAnimalUid(cow.animalUid, existing.animalUid)))) {
      throw new Error('牛台帳へ移行した子牛の原本は削除できません。');
    }
    if (context.cloudEnabled) await syncCalfDeletionToCloud(existing, context);
    if (!await deleteMatchingUnsharedCalf(context, id, existing)) {
      throw new Error('子牛が変更されたため、端末内の記録を保持しています。画面を開き直してください。');
    }
  });
}
