import {observeUsageSave} from './usageAnalyticsTracking';
import {bindCalvingMother,retainCalvingLinks,hasCalvingMotherLink,hasCalvingChildLink,hasPortableCalving,resolveCalvingMother,resolveCalvingChild,portableCalvingWire} from './calvingAnimalLink';
import { hasBreedingAnimalLink,resolveBoundBreedingCow } from './breedingAnimalLink';
import {
  deleteRecord,
  getAllRecords,
  getRecordById,
  saveRecord,
} from '../storage/repository';
import { openFarmProDatabase } from '../storage/db';
import { getAuthToken } from './authClient';
import { getCurrentFarmProPlanId } from '../plans/current-plan';
import { getFarmProPlan } from '../plans/policy';
import { assertAnimalUidWrite } from './animalUidIdentity';
import type { CalfRecordForSync } from './calfRecordSync';
import { prepareCalfSyncRecord, syncSavedCalfIfEnabled } from './calfApi';
import { assertAnimalSyncContext, assertUniqueCalfIdentity, sameAnimalSyncRecord, withAnimalSync } from './animalRecordSyncSafety';
import {
  assertCalvingSyncContext,
  calvingSyncContext,
  pullNewerCalvingRecordsFromCloud as pullCalvingRecordsFromCloud,
  withCalvingSync,
  withCalvingSyncRequest,
  type CalvingSyncContext,
} from './calvingRecordSync';
import type { StoredRecord } from '../storage/types';

export type CalvingRecord = {
  id?: string;
  cowId?: string;
  sourceScheduleId?: string;
  cattleId?: string;
  targetAnimalUid?:string;
  targetAnimalSyncId?:string;
  targetAnimalKind?:'cattle';
  calfAnimalUid?:string;
  calfSyncRecordId?:string;
  parentageAtCalving?:{method:string;geneticMotherCowId:string;geneticMotherCowName:string;sireName:string};
  cloudUpdatedAt?:string;
  calvingPortableSyncPending?:boolean;
  calvingPortableSyncOwner?:string;
  cowName?: string;
  expectedCalvingDate?: string;
  actualCalvingDate?: string;
  calfName?: string;
  calfSex?: string;
  birthWeightKg?: number | string;
  calvingResult?: string;
  colostrumStatus?: string;
  memo?: string;
  registeredToCalfLedger?: boolean;
  calfId?: string;
  calfRecoveryDismissedAt?: string;
  breedingId?: string;
  breedingLinked?: boolean;
  breedingLinkedAt?: string;
  createdAt?: string;
  updatedAt?: string;
  daysFromExpected?: number | null;
  calvingSyncFreeEditPending?: boolean;
};

type StoredCalvingRecord = CalvingRecord & { id: string; deletedAt?: string };

type StoredBreedingRecord = StoredRecord & {
  id: string | number;
  recordKind?: string;
  targetAnimalUid?:string;
  targetAnimalSyncId?:string;
  targetAnimalKind?:'cattle';
  cowEarTag?: string;
  cowId?: string;
  cowName?: string;
  pregnancyResult?: string;
  breedingStatus?: string;
  status?: string;
  breedingMethod?: string;
  expectedCalvingDate?: string;
  bullName?: string;
  donorCowName?: string;
  donorCowEarTag?: string;
  embryoSireName?: string;
  note?: string;
  calvingId?: string;
  calvedAt?: string;
};

type StoredCalfRecord = CalfRecordForSync & {
  id: number;
  animalUid?: string;
  name?: string;
  calfNumber?: string;
  earTag?: string;
  sex?: string;
  birthday?: string;
  birthDate?: string;
  birthWeightKg?: number;
  startWeight?: number;
  currentWeight?: number;
  motherCowId?: string;
  motherName?: string;
  motherCowName?: string;
  recipientCowId?: string;
  recipientCowName?: string;
  geneticMotherCowId?: string;
  geneticMotherCowName?: string;
  sireName?: string;
  breedingMethod?: string;
  breedingId?: string;
  calvingId?: string;
  memo?: string;
  createdAt?: string;
  updatedAt?: string;
  deletedAt?: string;
};

export type RegisterCalfResponse = {
  ok: boolean;
  calf: StoredCalfRecord;
  calving: CalvingRecord;
};

export type CalfRecoveryCandidate = {
  calvingId: string;
  calfId?: string;
  calfName: string;
  calfSex: string;
  actualCalvingDate: string;
  cowName: string;
};

export async function getCalfRecoveryCandidates(): Promise<CalfRecoveryCandidate[]> {
  const [calvings, calves] = await Promise.all([
    getAllRecords<StoredCalvingRecord>('calvings'),
    getAllRecords<StoredCalfRecord>('calves'),
  ]);

  const existingCalvingIds = new Set(
    calves
      .map((calf) => String(calf.calvingId || '').trim())
      .filter(Boolean),
  );

  return calvings
    .filter((record) =>
      Boolean(record.id) &&
      !record.deletedAt &&
      Boolean(record.registeredToCalfLedger) &&
      !record.calfRecoveryDismissedAt &&
      !hasCalvingChildLink(record) &&
      normalizeCalvingResult(record.calvingResult) !== '死産' &&
      Boolean(record.actualCalvingDate) &&
      !existingCalvingIds.has(String(record.id)),
    )
    .map((record) => ({
      calvingId: String(record.id),
      calfId: record.calfId || '',
      calfName: String(record.calfName || '').trim(),
      calfSex: String(record.calfSex || '不明'),
      actualCalvingDate: String(record.actualCalvingDate || ''),
      cowName: String(record.cowName || '').trim(),
    }))
    .sort((a, b) => b.actualCalvingDate.localeCompare(a.actualCalvingDate));
}

export async function dismissCalfRecoveryCandidate(calvingId: string) {
  const context = calvingSyncContext();
  const existing = await getRecordById<StoredCalvingRecord>('calvings', calvingId);
  assertCalvingSyncContext(context);
  if (!existing || existing.deletedAt) throw new Error('分娩記録が見つかりません。');

  const saved = await saveRecord<StoredCalvingRecord>('calvings', protectFreeCalvingEdit({
    ...existing,
    calfRecoveryDismissedAt: new Date().toISOString(),
  }, getFarmProPlan(context.plan).multiDeviceSync));
  assertCalvingSyncContext(context);
  return withComputedFields(await syncSavedCalvingIfEnabled(saved, context));
}

function shouldUseCloudSync() {
  return getFarmProPlan(getCurrentFarmProPlanId()).multiDeviceSync;
}

async function readSyncApiError(response: Response): Promise<string> {
  try {
    const body = await response.json() as { message?: string };
    return body.message || `分娩記録のクラウド同期に失敗しました（${response.status}）`;
  } catch {
    return `分娩記録のクラウド同期に失敗しました（${response.status}）`;
  }
}

function protectFreeCalvingEdit(
  record: StoredCalvingRecord, cloudEnabled: boolean, existing?: StoredCalvingRecord,
): StoredCalvingRecord {
  const {farmId,userId}=calvingSyncContext();
  const pending = cloudEnabled && hasPortableCalving(record) ? {...record,calvingPortableSyncPending:true,calvingPortableSyncOwner:JSON.stringify([farmId,userId])} : record;
  return !cloudEnabled || existing?.calvingSyncFreeEditPending || record.calvingSyncFreeEditPending
    ? { ...pending, calvingSyncFreeEditPending: true } : pending;
}

function calvingRecordForCloud(record: StoredCalvingRecord): StoredCalvingRecord {
  return portableCalvingWire(record);
}

async function acknowledgeFreeCalvingEdit(record: StoredCalvingRecord, context: CalvingSyncContext, revision?:string): Promise<StoredCalvingRecord> {
  assertCalvingSyncContext(context);
  const database = await openFarmProDatabase();
  assertCalvingSyncContext(context);
  const {calvingSyncFreeEditPending:_free,calvingPortableSyncPending:_pending,calvingPortableSyncOwner:_owner,...local}=record;
  const acknowledged={...local,...(revision?{cloudUpdatedAt:revision}:{})};
  return new Promise((resolve, reject) => {
    const transaction = database.transaction('calvings', 'readwrite');
    const store = transaction.objectStore('calvings');
    const request = store.get(record.id);
    let accepted = false;
    let failure: unknown;
    request.onsuccess = () => {
      try {
        assertCalvingSyncContext(context);
        // Metadata is part of the original. An ACK must not clear another
        // Free edit or recreate a row removed by a restore or concurrent writer.
        if (!sameAnimalSyncRecord(request.result, record)) return;
        store.put(acknowledged);
        accepted = true;
      } catch (error) { failure = error; transaction.abort(); }
    };
    transaction.onabort = transaction.onerror = () => reject(failure ?? transaction.error ?? new Error('分娩記録の保存確認に失敗しました。'));
    transaction.oncomplete = () => {
      try { assertCalvingSyncContext(context); resolve(accepted ? acknowledged : record); }
      catch (error) { reject(error); }
    };
  });
}

async function syncCalvingRecordToCloud(record: StoredCalvingRecord, context: CalvingSyncContext) {
  assertCalvingSyncContext(context);
  const token = context.token;
  if (!token) throw new Error('ログイン情報がないため分娩記録を同期できません。');
  const wire = calvingRecordForCloud(record);

  const send = async (signal: AbortSignal) => {
    const response = await fetch(`/api/calvings/record-sync/${encodeURIComponent(record.id)}`, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        ...(hasPortableCalving(record)?(record.cloudUpdatedAt?{'If-Match':JSON.stringify(record.cloudUpdatedAt)}:{'If-None-Match':'*'}):{}),
      },
      body: JSON.stringify(wire),
      signal,
    });
    assertCalvingSyncContext(context);
    if (!response.ok) throw new Error(await readSyncApiError(response));
    if (record.calvingSyncFreeEditPending || hasPortableCalving(record)) {
      const acknowledged = await response.json() as Record<string, unknown> | null;
      assertCalvingSyncContext(context);
      // A legacy server can return a tombstone with HTTP 200. Only a matching
      // live acknowledgement may release the locally protected Free edit.
      if (!acknowledged || Array.isArray(acknowledged) || acknowledged.deletedAt ||
          String(acknowledged.id) !== String(record.id) || Object.entries(wire).some(([key, value]) =>
            key !== 'id' && value !== undefined && !sameAnimalSyncRecord(acknowledged[key], value))) {
        throw new Error('分娩記録の保存結果を確認できません。端末の編集内容を保持しています。');
      }
      if (hasPortableCalving(record) && (typeof acknowledged.cloudUpdatedAt!=='string'||!Number.isFinite(Date.parse(acknowledged.cloudUpdatedAt)))) throw new Error('分娩記録の同期確認番号がありません。');
      return typeof acknowledged.cloudUpdatedAt==='string'?acknowledged.cloudUpdatedAt:undefined;
    }
    // Learn a server revision for a legacy record before an explicit child registration.
    const legacyAck=await response.json().catch(()=>null) as Record<string,unknown>|null;
    return legacyAck&&String(legacyAck.id)===String(record.id)&&Object.entries(wire).every(([k,v])=>k==='id'||v===undefined||sameAnimalSyncRecord(legacyAck[k],v))&&typeof legacyAck.cloudUpdatedAt==='string'&&Number.isFinite(Date.parse(legacyAck.cloudUpdatedAt))?legacyAck.cloudUpdatedAt:undefined;
  };
  return withCalvingSyncRequest(send);
}

async function syncSavedCalvingIfEnabled(record: StoredCalvingRecord, context: CalvingSyncContext): Promise<StoredCalvingRecord> {
  assertCalvingSyncContext(context);
  if (!getFarmProPlan(context.plan).multiDeviceSync) return record;
  try {
    const revision=await syncCalvingRecordToCloud(record, context);
    if (record.calvingSyncFreeEditPending || hasPortableCalving(record) || revision) return await acknowledgeFreeCalvingEdit(record, context,revision);
  } catch (error) {
    console.warn('分娩記録は端末内に保存しましたが、クラウド同期に失敗しました。', error);
  }
  return record;
}

export async function pullNewerCalvingRecordsFromCloud(): Promise<number> {
  if (!shouldUseCloudSync()) return 0;
  if (!getAuthToken()) throw new Error('ログイン情報がないため分娩記録を同期できません。');
  // Plan readers and the calving list must apply the same deletion rules.
  return (await pullCalvingRecordsFromCloud()).applied;
}

async function syncCalvingDeletionToCloud(id: string, context: CalvingSyncContext,record?:StoredCalvingRecord) {
  assertCalvingSyncContext(context);
  if (!getFarmProPlan(context.plan).multiDeviceSync) return;

  const token = context.token;
  if (!token) throw new Error('ログイン情報がないため分娩記録を削除できません。');

  await withCalvingSyncRequest(async (signal) => {
    const response = await fetch(`/api/calvings/record-sync/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}`, ...(record&&hasPortableCalving(record)&&record.cloudUpdatedAt?{'If-Match':JSON.stringify(record.cloudUpdatedAt)}:{}) },
      signal,
    });
    assertCalvingSyncContext(context);
    if (!response.ok) throw new Error(await readSyncApiError(response));
  });
}

function createId(prefix: string) {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function normalizeCalvingResult(result?: string) {
  if (!result) return '自然分娩';
  if (result === '正常') return '自然分娩';
  if (result === '介助分娩' || result === '要確認') return '難産';
  if (result === '中止') return '死産';
  return result;
}

function daysDifference(actual?: string, expected?: string) {
  if (!actual || !expected) return null;
  const actualDate = new Date(`${actual}T00:00:00`);
  const expectedDate = new Date(`${expected}T00:00:00`);
  if (Number.isNaN(actualDate.getTime()) || Number.isNaN(expectedDate.getTime())) return null;
  return Math.round((actualDate.getTime() - expectedDate.getTime()) / (1000 * 60 * 60 * 24));
}

function normalizeRecord(input: CalvingRecord, existing?: StoredCalvingRecord): StoredCalvingRecord {
  const birthWeight = input.birthWeightKg === '' || input.birthWeightKg === undefined || input.birthWeightKg === null
    ? ''
    : Number(input.birthWeightKg);

  return {
    ...existing,
    ...input,
    id: existing?.id || input.id || createId('calving'),
    cowId: input.cowId || '',
    cowName: input.cowName || '',
    expectedCalvingDate: input.expectedCalvingDate || '',
    actualCalvingDate: input.actualCalvingDate || '',
    calfName: input.calfName || '',
    calfSex: input.calfSex || '不明',
    birthWeightKg: Number.isNaN(birthWeight) ? '' : birthWeight,
    calvingResult: normalizeCalvingResult(input.calvingResult),
    colostrumStatus: input.colostrumStatus || '未確認',
    memo: input.memo || '',
    registeredToCalfLedger: Boolean(input.registeredToCalfLedger ?? existing?.registeredToCalfLedger),
    calfId: input.calfId || existing?.calfId || '',
    calfRecoveryDismissedAt: input.calfRecoveryDismissedAt || existing?.calfRecoveryDismissedAt || '',
    breedingId: input.breedingId || existing?.breedingId || '',
    breedingLinked: Boolean(input.breedingLinked ?? existing?.breedingLinked),
    breedingLinkedAt: input.breedingLinkedAt || existing?.breedingLinkedAt || '',
  };
}

function withComputedFields(record: StoredCalvingRecord): CalvingRecord {
  return {
    ...record,
    calvingResult: normalizeCalvingResult(record.calvingResult),
    daysFromExpected: daysDifference(record.actualCalvingDate, record.expectedCalvingDate),
  };
}

function isDuplicateCalf(calves: StoredCalfRecord[], record: StoredCalvingRecord) {
  const calfName = (record.calfName || '').trim();
  const birthDate = (record.actualCalvingDate || '').trim();
  const motherCowId = (record.cowId || '').trim();
  const motherCowName = (record.cowName || '').trim();

  return calves.some((calf) => {
    const sameName = Boolean(calfName) && [calf.name, calf.earTag].some((v) => String(v || '').trim() === calfName);
    const sameBirthMother = Boolean(birthDate) && String(calf.birthDate || '').trim() === birthDate &&
      ((Boolean(motherCowId) && String(calf.recipientCowId || calf.motherCowId || '').trim() === motherCowId) ||
       (Boolean(motherCowName) && String(calf.recipientCowName || calf.motherCowName || '').trim() === motherCowName));
    return sameName || sameBirthMother;
  });
}

function waitForRequest<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('データ処理に失敗しました。'));
  });
}

function waitForTransaction(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error('保存処理に失敗しました。'));
    transaction.onabort = () => reject(transaction.error ?? new Error('保存処理が中断されました。'));
  });
}

/** List readers must never register a calf or update a mother-cattle link. */
export async function fetchCalvingsReadOnly(): Promise<CalvingRecord[]> {
  const records = await getAllRecords<StoredCalvingRecord>('calvings');
  return records.filter(record => !record.deletedAt).map(withComputedFields);
}

/** Reading the calving list must never create or mutate a calf.
 * Registration is an explicit, confirmed action via registerCalvingToCalfLedger().
 */
export async function fetchCalvings() {
  return fetchCalvingsReadOnly();
}

export async function fetchCalving(id: string) {
  const record = await getRecordById<StoredCalvingRecord>('calvings', id);
  if (!record || record.deletedAt) throw new Error('分娩記録が見つかりません。');
  return withComputedFields(record);
}

export async function createCalving(record: CalvingRecord) {
  return observeUsageSave(async () => {
  const context = calvingSyncContext();
  let normalized = protectFreeCalvingEdit(normalizeRecord(record), getFarmProPlan(context.plan).multiDeviceSync);
  if(hasCalvingChildLink(record)||record.parentageAtCalving)throw new Error('新規分娩に既存の産子リンクを指定できません。');
  if (!record.breedingId) {
    const cows=await getAllRecords('cattle');
    assertCalvingSyncContext(context);
    const link=bindCalvingMother(record,cows);
    normalized=protectFreeCalvingEdit({...normalized,...link} as StoredCalvingRecord,getFarmProPlan(context.plan).multiDeviceSync);
    if(hasCalvingMotherLink(normalized)) {
      const db=await openFarmProDatabase();assertCalvingSyncContext(context);
      const tx=db.transaction(['calvings','cattle'],'readwrite');
      const current=await waitForRequest(tx.objectStore('cattle').getAll());
      const cow=resolveCalvingMother(normalized,current);
      if(!cow||String(cow.earTag)!==String(record.cowId)||String(cow.name)!==String(record.cowName)||(record.cattleId&&String(cow.id)!==String(record.cattleId))){tx.abort();throw new Error('分娩母の共通IDを確認できません。');}
      assertCalvingSyncContext(context);
      const now=new Date().toISOString();
      normalized={...normalized,cattleId:String(cow.id),createdAt:now,updatedAt:now};
      await waitForRequest(tx.objectStore('calvings').add(normalized));await waitForTransaction(tx);
      return withComputedFields(await syncSavedCalvingIfEnabled(normalized,context));
    }
    const saved = await saveRecord('calvings', normalized);
    return withComputedFields(await syncSavedCalvingIfEnabled(saved, context));
  }

  const database = await openFarmProDatabase();
  assertCalvingSyncContext(context);
  const transaction = database.transaction(['calvings', 'breedings','cattle'], 'readwrite');
  const calvingsStore = transaction.objectStore('calvings');
  const breedingsStore = transaction.objectStore('breedings');
  let breeding = await waitForRequest(
    breedingsStore.get(record.breedingId) as IDBRequest<StoredBreedingRecord | undefined>,
  );

  if (!breeding && /^\d+$/.test(String(record.breedingId))) {
    breeding = await waitForRequest(
      breedingsStore.get(Number(record.breedingId)) as IDBRequest<StoredBreedingRecord | undefined>,
    );
  }

  if (!breeding) {
    transaction.abort();
    throw new Error('連携する繁殖記録が見つかりません。');
  }
  if (hasBreedingAnimalLink(breeding)) {
    const cattle = await waitForRequest(transaction.objectStore('cattle').getAll());
    const cow=resolveBoundBreedingCow(breeding,cattle);
    if (!cow || (record.cattleId && String(cow.id)!==String(record.cattleId)) ||
        (record.cowId!==cow.earTag && record.cowId!==breeding.cowEarTag) ||
        (record.cowName!==cow.name && record.cowName!==breeding.cowName)) {
      transaction.abort();
      throw new Error('繁殖記録の母牛と分娩対象の共通IDが一致しません。分娩記録は保存していません。');
    }
    const method=String(breeding.breedingMethod||'');
    const et=method==='受精卵移植';
    normalized={...normalized,targetAnimalUid:breeding.targetAnimalUid,targetAnimalSyncId:breeding.targetAnimalSyncId,targetAnimalKind:'cattle',cattleId:String(cow.id),cowId:cow.earTag,cowName:cow.name,
      parentageAtCalving:{method,geneticMotherCowId:et?String(breeding.donorCowEarTag||''):String(cow.earTag||''),geneticMotherCowName:et?String(breeding.donorCowName||''):String(cow.name||''),sireName:String((et?breeding.embryoSireName:breeding.bullName)||'')}};
  }
  if (breeding.calvingId) {
    const linkedRecord = await waitForRequest(
      calvingsStore.get(String(breeding.calvingId)) as IDBRequest<StoredCalvingRecord | undefined>,
    );
    if (linkedRecord) {
      transaction.abort();
      throw new Error('この繁殖記録はすでに分娩記録へ連携済みです。');
    }
  }

  const now = new Date().toISOString();
  const linkedCalving: StoredCalvingRecord = protectFreeCalvingEdit({
    ...normalized,
    breedingId: String(breeding.cloudRecordId??breeding.id),
    breedingLinked: true,
    breedingLinkedAt: now,
    createdAt: now,
    updatedAt: now,
  },getFarmProPlan(context.plan).multiDeviceSync);
  const updatedBreeding: StoredBreedingRecord = {
    ...breeding,
    ...(breeding.recordKind === 'advanced'
      ? { status: '分娩済み' }
      : { breedingStatus: '分娩済み' }),
    calvingId: linkedCalving.id,
    calvedAt: record.actualCalvingDate || now,
    updatedAt: now,
  };

  assertCalvingSyncContext(context);
  await Promise.all([
    waitForRequest(calvingsStore.add(linkedCalving)),
    waitForRequest(breedingsStore.put(updatedBreeding)),
  ]);
  await waitForTransaction(transaction);
  return withComputedFields(await syncSavedCalvingIfEnabled(linkedCalving, context));
  });
}

export async function updateCalving(id: string, record: CalvingRecord) {
  return observeUsageSave(async () => {
  return withCalvingSync(async (context) => {
    const existing = await getRecordById<StoredCalvingRecord>('calvings', id);
    assertCalvingSyncContext(context);
    if (!existing || existing.deletedAt) throw new Error('分娩記録が見つかりません。');
    const link=retainCalvingLinks(existing,record);
    const saved = await saveRecord('calvings', protectFreeCalvingEdit(
      normalizeRecord({ ...record, ...link, id }, existing), getFarmProPlan(context.plan).multiDeviceSync, existing,
    ));
    assertCalvingSyncContext(context);
    const acknowledged = await syncSavedCalvingIfEnabled(saved, context);
    assertCalvingSyncContext(context);
    return withComputedFields(acknowledged);
  });
  });
}

export async function deleteCalving(id: string) {
  return withCalvingSync(async (context) => {
    const existing = await getRecordById<StoredCalvingRecord>('calvings', id);
    assertCalvingSyncContext(context);
    if (!existing || existing.deletedAt) throw new Error('分娩記録が見つかりません。');

    if (hasPortableCalving(existing) && getFarmProPlan(context.plan).multiDeviceSync && !existing.cloudUpdatedAt) throw new Error('クラウド保存を確認できない分娩記録は削除できません。同期を確認してください。');
    await syncCalvingDeletionToCloud(id, context,existing);
    assertCalvingSyncContext(context);

    if (existing.breedingId) {
      const candidates=(await getAllRecords<StoredBreedingRecord>('breedings')).filter(row=>String(row.cloudRecordId??row.id)===String(existing.breedingId));
      const breeding=candidates.length===1?candidates[0]:undefined;
      assertCalvingSyncContext(context);

      if (breeding && String(breeding.calvingId || '') === id) {
        await saveRecord('breedings', {
          ...breeding,
          ...(breeding.recordKind === 'advanced'
            ? { status: '受胎' }
            : { breedingStatus: '受胎' }),
          calvingId: '',
          calvedAt: '',
          updatedAt: new Date().toISOString(),
        });
        assertCalvingSyncContext(context);
      }
    }

    await deleteRecord('calvings', id);
    assertCalvingSyncContext(context);
    return { ok: true };
  });
}

export async function registerCalvingToCalfLedger(id: string): Promise<RegisterCalfResponse> {
  return withAnimalSync('calves', async context => {
    const record = await getRecordById<StoredCalvingRecord>('calvings', id);
    assertAnimalSyncContext(context);
    if (!record || record.deletedAt) throw new Error('分娩記録が見つかりません。');
    if (normalizeCalvingResult(record.calvingResult) === '死産') throw new Error('死産の記録は子牛台帳へ登録しません。');
    if (!record.actualCalvingDate) throw new Error('実分娩日がないため、子牛台帳へ登録できません。');

    const calves = await getAllRecords<StoredCalfRecord>('calves');
    assertAnimalSyncContext(context);
    if (hasCalvingChildLink(record)) throw new Error('この分娩記録は子牛台帳へ登録済みです。同期を確認してください。');
    const linkedCalf = calves.find((calf) => String(calf.calvingId || '') === record.id);
    // A stale registeredToCalfLedger flag cannot override a real linked child.
    if (linkedCalf) {
      throw new Error('この分娩記録はすでに子牛台帳へ登録済みです。');
    }
    if (isDuplicateCalf(calves, record)) {
      throw new Error('同じ子牛耳標番号、または同じ分娩母・生年月日の子牛がすでに子牛台帳にある可能性があります。重複を確認してください。');
    }

    const breeding = record.breedingId
      ? await getRecordById<StoredBreedingRecord>('breedings', record.breedingId)
      : undefined;
    assertAnimalSyncContext(context);
    const cows=hasCalvingMotherLink(record)?await getAllRecords('cattle'):[];
    assertAnimalSyncContext(context);
    const mother=hasCalvingMotherLink(record)?resolveCalvingMother(record,cows):undefined;
    if (hasCalvingMotherLink(record)&&!mother) throw new Error('分娩母の共通IDを確認できません。子牛台帳は変更していません。');
    const recipientId=String(mother?.earTag??record.cowId??''); const recipientName=String(mother?.name??record.cowName??'');
    const method=record.parentageAtCalving?.method??breeding?.breedingMethod??'';
    const isEt = method === '受精卵移植';
    const geneticMotherCowId = record.parentageAtCalving?.geneticMotherCowId??(isEt ? breeding?.donorCowEarTag || '' : recipientId);
    const geneticMotherCowName = record.parentageAtCalving?.geneticMotherCowName??(isEt ? breeding?.donorCowName || '' : recipientName);
    const sireName = record.parentageAtCalving?.sireName??(isEt ? breeding?.embryoSireName || '' : breeding?.bullName || '');

    const now = new Date().toISOString();
    const nextCalfId = calves.reduce((max, calf) => Math.max(max, Number(calf.id) || 0), 0) + 1;
    const calfId = nextCalfId;
    const calfEarTag = (record.calfName || '').trim();
    const temporaryCalfNumber = `TEMP-${record.id}`;
    const birthWeight = typeof record.birthWeightKg === 'number' && Number.isFinite(record.birthWeightKg)
      ? record.birthWeightKg
      : 0;
    const memoLines = [
      record.memo || '',
      isEt ? '繁殖方法: 受精卵移植' : breeding?.breedingMethod ? `繁殖方法: ${breeding.breedingMethod}` : '',
      isEt ? `分娩母・受卵牛: ${record.cowId || '-'} ${record.cowName || ''}`.trim() : '',
      geneticMotherCowName || geneticMotherCowId
        ? `遺伝的母牛: ${geneticMotherCowId || '-'} ${geneticMotherCowName || ''}`.trim()
        : '',
      sireName ? `父牛: ${sireName}` : '',
      record.calvingResult ? `分娩結果: ${normalizeCalvingResult(record.calvingResult)}` : '',
      record.colostrumStatus ? `初乳確認: ${record.colostrumStatus}` : '',
    ].filter(Boolean);

    const calf = prepareCalfSyncRecord<StoredCalfRecord>({
      id: calfId,
      animalUid: crypto.randomUUID(),
      // The calving form's calfName field contains the ear tag, not the name.
      name: '',
      calfNumber: calfEarTag || temporaryCalfNumber,
      earTag: calfEarTag,
      sex: record.calfSex || '不明',
      birthday: record.actualCalvingDate,
      birthDate: record.actualCalvingDate,
      birthWeightKg: birthWeight,
      startWeight: birthWeight,
      currentWeight: birthWeight,
      motherCowId: geneticMotherCowId,
      motherName: geneticMotherCowName,
      motherCowName: geneticMotherCowName,
      recipientCowId: recipientId,
      recipientCowName: recipientName,
      ...(mother?{recipientAnimalUid:record.targetAnimalUid,recipientAnimalSyncId:record.targetAnimalSyncId}:{}),
      geneticMotherCowId,
      geneticMotherCowName,
      sireName,
      breedingMethod: method,
      breedingId: record.breedingId || '',
      calvingId: record.id,
      memo: memoLines.join('\n'),
      createdAt: now,
      updatedAt: now,
    }, undefined, context);

    const updatedCalving = protectFreeCalvingEdit({
      ...record,
      registeredToCalfLedger: true,
      calfId: String(calf.id),
      calfAnimalUid:calf.animalUid,
      calfSyncRecordId:`calving:${record.id}`,
      updatedAt: now,
    }, context.cloudEnabled);

    const database = await openFarmProDatabase();
    assertAnimalSyncContext(context);
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(mother?['calves','calvings','cattle']:['calves','calvings'], 'readwrite');
      const calfStore = transaction.objectStore('calves');
      const calvingStore = transaction.objectStore('calvings');
      const currentCalf = calfStore.get(calf.id);
      const currentCalving = calvingStore.get(id);
      // Check the original rows atomically with the insertion to block late duplicates.
      const currentCalves = calfStore.getAll() as IDBRequest<StoredCalfRecord[]>;
      const currentCows=mother?transaction.objectStore('cattle').getAll():undefined;
      let remaining = currentCows?4:3;
      let failure: unknown;
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => { failure ??= transaction.error; };
      transaction.onabort = () => reject(failure ?? transaction.error ?? new Error('子牛台帳への登録を中止しました。'));
      const commit = () => {
        if (--remaining !== 0) return;
        try {
          assertAnimalSyncContext(context);
          if (currentCalf.result !== undefined || !sameAnimalSyncRecord(currentCalving.result, record) ||
              currentCalves.result.some(existing =>
                String(existing.calvingId || '').trim() === id || isDuplicateCalf([existing], record))) {
            throw new Error('登録対象の記録が変更されました。子牛台帳と分娩記録を確認してください。');
          }
          if(currentCows&&!sameAnimalSyncRecord(resolveCalvingMother(record,currentCows.result),mother))throw new Error('分娩母の記録が変更されました。');
          // Keep manual and calving-based registrations on one identity rule.
          assertUniqueCalfIdentity(currentCalves.result, calf, undefined);
          assertAnimalUidWrite(currentCalves.result, calf);
          calfStore.put(calf);
          calvingStore.put(updatedCalving);
        } catch (error) {
          failure = error;
          transaction.abort();
        }
      };
      currentCalf.onsuccess = commit;
      currentCalving.onsuccess = commit;
      currentCalves.onsuccess = commit;
      if(currentCows)currentCows.onsuccess=commit;
    });
    assertAnimalSyncContext(context);
    await syncSavedCalfIfEnabled(calf, context);
    const savedCalf = await getRecordById<StoredCalfRecord>('calves', calf.id);
    assertAnimalSyncContext(context);
    // The calf must be acknowledged before publishing the new child link.
    const calvingContext=calvingSyncContext();
    assertAnimalSyncContext(context);
    const syncedCalving=savedCalf && savedCalf.cloudSyncPending===false && context.cloudEnabled
      ? await syncSavedCalvingIfEnabled(updatedCalving,calvingContext):updatedCalving;
    return { ok: true, calf: savedCalf ?? calf, calving: withComputedFields(syncedCalving) };
  });
}

/** Only retry paid saves from the same account; Free edits still need explicit confirmation.
 * Caller holds the calving sync lock. The server checks the original revision.
 */
export async function retryPendingPortableCalvings(context:CalvingSyncContext):Promise<void> {
  if(!getFarmProPlan(context.plan).multiDeviceSync||!context.token)return;
  const rows=await getAllRecords<StoredCalvingRecord>('calvings');
  const pending=rows.filter(r=>!r.deletedAt&&r.calvingPortableSyncPending&&!r.calvingSyncFreeEditPending&&r.calvingPortableSyncOwner===JSON.stringify([context.farmId,context.userId])&&hasPortableCalving(r));
  if(!pending.length)return;
  const [cows,calves]=await Promise.all([getAllRecords('cattle'),getAllRecords('calves')]);
  for(const row of pending){
    assertCalvingSyncContext(context);
    const mother=hasCalvingMotherLink(row)?resolveCalvingMother(row,cows):undefined;
    const calf=hasCalvingChildLink(row)?resolveCalvingChild(row,calves):undefined;
    if(hasCalvingMotherLink(row)&&(!mother||mother.cloudSyncPending!==false)||hasCalvingChildLink(row)&&(!calf||calf.cloudSyncPending!==false))continue;
    const current=await getRecordById<StoredCalvingRecord>('calvings',row.id);
    assertCalvingSyncContext(context);
    if(sameAnimalSyncRecord(current,row))await syncSavedCalvingIfEnabled(row,context);
  }
}
