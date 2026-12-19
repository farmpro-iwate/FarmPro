import { getAuthToken, getStoredAuthUser } from './authClient';
import { getCurrentFarmProPlanId } from '../plans/current-plan';
import { getFarmProPlan } from '../plans/policy';
import { openFarmProDatabase } from '../storage/db';
import { matchingPromotionSource, promotionSourceSyncId } from './animalPromotionIdentity';
import { assertAnimalUidWrite, sameAnimalUid } from './animalUidIdentity';
import type { StoredRecord } from '../storage/types';

export type AnimalSyncStore = 'cattle' | 'calves';
export type AnimalSyncContext = {
  farmId: string | null;
  userId: string | null;
  token: string | null;
  cloudEnabled: boolean;
  planId: string;
};
export type AnimalSyncOrigin = {
  version: 1;
  farmId: string;
  userId: string;
  ownerId: string;
};

export const ANIMAL_SYNC_STATUS_EVENT = 'farmpro:animal-sync-status';

export function getAnimalSyncContext(): AnimalSyncContext {
  const user = getStoredAuthUser();
  const planId = getCurrentFarmProPlanId();
  return {
    farmId: user?.farmId ?? null,
    userId: user?.id ?? null,
    token: getAuthToken(),
    cloudEnabled: getFarmProPlan(planId).multiDeviceSync,
    planId,
  };
}

export class AnimalSyncContextChangedError extends Error {
  constructor() {
    super('ログインまたは農場の情報が変わったため、牛・子牛の同期を中止しました。画面を開き直してください。');
    this.name = 'AnimalSyncContextChangedError';
  }
}

export function assertAnimalSyncContext(expected: AnimalSyncContext): void {
  const current = getAnimalSyncContext();
  if (current.farmId !== expected.farmId || current.userId !== expected.userId ||
      current.token !== expected.token || current.cloudEnabled !== expected.cloudEnabled ||
      current.planId !== expected.planId) throw new AnimalSyncContextChangedError();
}

const pending = new Map<string, Promise<void>>();

/** Serialize this farm's local save, upload, import and deletion; do not nest. */
export async function withAnimalSync<T>(
  store: AnimalSyncStore,
  action: (context: AnimalSyncContext) => Promise<T>,
): Promise<T> {
  const context = getAnimalSyncContext();
  const key = `farmpro:animal-record-sync:${store}:${encodeURIComponent(context.farmId || 'anonymous')}`;
  const run = () => { assertAnimalSyncContext(context); return action(context); };
  if (navigator.locks?.request) return navigator.locks.request(key, run);
  const previous = pending.get(key) ?? Promise.resolve();
  const work = previous.then(run);
  const settled = work.then(() => undefined, () => undefined);
  pending.set(key, settled);
  try { return await work; }
  finally { if (pending.get(key) === settled) pending.delete(key); }
}

export async function withAnimalSyncRequest<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error('牛・子牛のクラウド通信が時間切れになりました。端末の記録を保持しています。'));
    }, 12000);
  });
  try { return await Promise.race([Promise.resolve().then(() => work(controller.signal)), timeout]); }
  finally { clearTimeout(timer!); }
}

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value as Record<string, unknown>)
    .sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, stableValue(item)]));
}

/** Includes transport metadata: an ACK must not erase a newer pending operation. */
export function sameAnimalSyncRecord(left: unknown, right: unknown): boolean {
  return JSON.stringify(stableValue(left)) === JSON.stringify(stableValue(right));
}

/** Common strong identity across manual registration, calving, edits and cloud writes. */
type CalfIdentity = StoredRecord & {
  calvingId?: unknown;
  identificationNumber?: unknown;
  calfNumber?: unknown;
  earTag?: unknown;
  deletedAt?: unknown;
};
function normalId(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '';
}
function strongCalfIdentity(record: CalfIdentity) {
  const tag = normalId(record.calfNumber || record.earTag);
  return {
    calvingId: normalId(record.calvingId),
    identification: normalId(record.identificationNumber),
    tag: tag && !/^TEMP-/i.test(tag) ? tag : '',
  };
}
function changedCalfIdentity(before: CalfIdentity | undefined, next: CalfIdentity): boolean {
  if (!before) return true;
  const left = strongCalfIdentity(before);
  const right = strongCalfIdentity(next);
  return left.calvingId !== right.calvingId || left.identification !== right.identification ||
    left.tag !== right.tag;
}
/**
 * Reject only new/changed strong-identity conflicts. Legacy duplicate records
 * remain editable for feeding/status without destroying history.
 */
export function assertUniqueCalfIdentity(
  existing: readonly CalfIdentity[], next: CalfIdentity, previous: CalfIdentity | undefined,
): void {
  if (!changedCalfIdentity(previous, next)) return;
  const id = strongCalfIdentity(next);
  for (const row of existing) {
    if (row.id === next.id || row.deletedAt) continue;
    const other = strongCalfIdentity(row);
    if (id.calvingId && id.calvingId === other.calvingId)
      throw new Error('この分娩記録から子牛がすでに登録されています。');
    if (id.identification && id.identification === other.identification)
      throw new Error(`個体識別番号「${id.identification}」はすでに子牛台帳へ登録されています。`);
    if (id.tag && id.tag === other.tag)
      throw new Error(`耳標番号「${id.tag}」はすでに子牛台帳へ登録されています。`);
  }
}

/** A restore or another local writer can bypass the lock. Compare and mutate atomically. */
export async function changeMatchingAnimal<T extends StoredRecord>(
  storeName: AnimalSyncStore,
  context: AnimalSyncContext,
  id: string | number,
  expected: T | undefined,
  next: T | undefined,
): Promise<boolean> {
  assertAnimalSyncContext(context);
  const database = await openFarmProDatabase();
  assertAnimalSyncContext(context);
  return new Promise((resolve, reject) => {
    const calfNext = storeName === 'calves' ? next as (T & {animalUid?:string;managementStatus?:string;cloudSyncPending?:boolean;promotedCattleId?:number}) | undefined : undefined;
    const calfPrevious = storeName === 'calves' ? expected as typeof calfNext : undefined;
    const completing = calfNext?.animalUid !== undefined && calfNext.managementStatus === '牛台帳へ移行済み' &&
      calfNext.cloudSyncPending === true && calfPrevious?.managementStatus !== '牛台帳へ移行済み';
    const transaction = database.transaction((storeName === 'cattle' && next) || completing ? ['cattle','calves'] : [storeName], 'readwrite');
    const store = transaction.objectStore(storeName);
    let changed = false;
    let failure: unknown;
    transaction.oncomplete = () => {
      try { assertAnimalSyncContext(context); resolve(changed); }
      catch (error) { reject(error); }
    };
    transaction.onabort = () => reject(failure ?? transaction.error ?? new Error('牛・子牛の記録更新を中止しました。'));
    transaction.onerror = () => { failure ??= transaction.error; };
    const request = store.get(id);
    // For every write to calves, validate identity in this same transaction.
    // This covers registration, editing, cloud pull and automatic retries, not
    // just the form's pre-flight duplicate check.
    const allRows = next ? store.getAll() as IDBRequest<(CalfIdentity & { animalUid?: unknown })[]> : null;
    const calves = storeName === 'cattle' && next ? transaction.objectStore('calves').getAll() : null;
    const destination = completing ? transaction.objectStore('cattle').getAll() : null;
    const commit = () => {
      if (request.readyState !== 'done' || (allRows && allRows.readyState !== 'done') ||
          (calves && calves.readyState !== 'done') || (destination && destination.readyState !== 'done')) return;
      try {
        assertAnimalSyncContext(context);
        if (!sameAnimalSyncRecord(request.result, expected)) return;
        if (next) {
          if (next.id !== id) throw new Error('更新対象の牛・子牛が一致しません。');
          if (allRows) {
            assertAnimalUidWrite(allRows.result, next, request.result);
            if (storeName === 'calves') assertUniqueCalfIdentity(
              allRows.result, next as CalfIdentity, request.result as CalfIdentity | undefined,
            );
          }
          if (calves) {
            const cow = next as T & { animalUid?: string; sourceCalfSyncId?: string; sourceCalfId?: number };
            const prior = request.result as typeof cow | undefined;
            const proof = matchingPromotionSource(calves.result, cow);
            if (proof.conflict || (prior && prior.sourceCalfSyncId !== cow.sourceCalfSyncId) ||
                (cow.sourceCalfSyncId !== undefined && cow.sourceCalfId !== undefined && cow.sourceCalfId !== proof.source?.id)) {
              throw new Error('移行元の子牛を安全に確認できません。端末の記録を保持しています。');
            }
          }
          if (calfNext?.animalUid !== undefined && calfPrevious?.managementStatus === '牛台帳へ移行済み' &&
              calfNext.managementStatus !== '牛台帳へ移行済み') {
            throw new Error('牛台帳への移行状態を元に戻すことはできません。');
          }
          if (destination && calfNext && allRows) {
            const source = calfNext as typeof calfNext & {syncRecordId?:string;calvingId?:string};
            const candidates = destination.result.filter(row => sameAnimalUid(row.animalUid,source.animalUid) ||
              row.sourceCalfSyncId === promotionSourceSyncId(source));
            const cow = candidates.length === 1 ? candidates[0] : undefined;
            const proof = cow && matchingPromotionSource(allRows.result as any[],cow);
            if (!cow || cow.deletedAt || cow.id !== calfNext.promotedCattleId ||
                !proof || proof.conflict || proof.source?.id !== id ||
                (cow.sourceCalfId !== undefined && cow.sourceCalfId !== id)) {
              throw new Error('移行先の牛台帳を安全に確認できません。子牛の原本を保持しています。');
            }
          }
          store.put(next);
        } else store.delete(id);
        changed = true;
      } catch (error) {
        failure = error;
        transaction.abort();
      }
    };
    request.onsuccess = commit;
    if (allRows) allRows.onsuccess = commit;
    if (calves) calves.onsuccess = commit;
    if (destination) destination.onsuccess = commit;
  });
}

/**
 * Deletion-specific guard for Issue #947. Checking duplicates before opening
 * the write transaction is not enough: a restore/other tab can add a child
 * after the first read. A single readwrite transaction rechecks *all* calves
 * and the expected original before deleting one row.
 */
export async function deleteMatchingUnsharedCalf<T extends StoredRecord & { calvingId?: string }>(
  context: AnimalSyncContext,
  id: string | number,
  expected: T,
): Promise<boolean> {
  assertAnimalSyncContext(context);
  const database = await openFarmProDatabase();
  assertAnimalSyncContext(context);
  return new Promise((resolve, reject) => {
    const tx = database.transaction('calves', 'readwrite');
    const store = tx.objectStore('calves');
    const current = store.get(id) as IDBRequest<T | undefined>;
    const all = store.getAll() as IDBRequest<T[]>;
    let changed = false;
    let failure: unknown;
    const verifyAndDelete = () => {
      if (current.readyState !== 'done' || all.readyState !== 'done') return;
      try {
        assertAnimalSyncContext(context);
        if (!sameAnimalSyncRecord(current.result, expected)) return;
        const calvingId = String(expected.calvingId || '').trim();
        if (calvingId && all.result.some(row => row.id !== id &&
            String(row.calvingId || '').trim() === calvingId)) {
          throw new Error('同じ分娩記録に紐づく子牛が複数あります。関連履歴の確認が終わるまで削除できません。');
        }
        store.delete(id);
        changed = true;
      } catch (error) {
        failure = error;
        tx.abort();
      }
    };
    tx.oncomplete = () => {
      try { assertAnimalSyncContext(context); resolve(changed); }
      catch (error) { reject(error); }
    };
    tx.onerror = () => { failure ??= tx.error; };
    tx.onabort = () => reject(failure ?? tx.error ?? new Error('子牛の削除を中止しました。'));
    current.onsuccess = verifyAndDelete;
    all.onsuccess = verifyAndDelete;
  });
}

function animalSyncOwner(farmId: string, create = false): string | null {
  try {
    const key = `farmpro.animalSyncOwner.${encodeURIComponent(farmId)}`;
    let owner = window.localStorage.getItem(key);
    if (!owner && create) {
      owner = crypto.randomUUID();
      window.localStorage.setItem(key, owner);
    }
    return owner || null;
  } catch { return null; }
}

export function newAnimalSyncOrigin(context: AnimalSyncContext): AnimalSyncOrigin | undefined {
  assertAnimalSyncContext(context);
  if (!context.cloudEnabled || !context.token || !context.farmId || !context.userId) return;
  const ownerId = animalSyncOwner(context.farmId, true);
  return ownerId ? { version: 1, farmId: context.farmId, userId: context.userId, ownerId } : undefined;
}

export function isOwnedAnimalSyncPending(
  record: { cloudSyncPending?: boolean; animalSyncOrigin?: AnimalSyncOrigin; deletedAt?: string },
  context: AnimalSyncContext,
): boolean {
  const origin = record.animalSyncOrigin;
  return record.cloudSyncPending === true && !record.deletedAt && context.cloudEnabled &&
    !!context.token && !!context.farmId && !!context.userId && origin?.version === 1 &&
    origin.farmId === context.farmId && origin.userId === context.userId &&
    origin.ownerId === animalSyncOwner(context.farmId);
}

/** Automatic retries belong to normal cattle/calves use, never recovery or settlement. */
export function canRetryAnimalSyncOnPage(pathname: string): boolean {
  return pathname === '/' || /^\/(?:cattle|calves|animal-lifecycle)(?:\/|$)/.test(pathname);
}

/** Repair only device-local references for a uniquely proven, completed promotion.
 * Neither cloud revision, business status nor queue metadata is changed. Both
 * pointers are committed together, or neither is. Never guess from numeric IDs.
 */
export async function reconcileConfirmedPromotionLinks(context: AnimalSyncContext): Promise<number> {
  assertAnimalSyncContext(context);
  const database = await openFarmProDatabase();
  assertAnimalSyncContext(context);
  return new Promise((resolve,reject) => {
    const tx = database.transaction(['calves','cattle'],'readwrite');
    const calfStore = tx.objectStore('calves'), cowStore = tx.objectStore('cattle');
    const calves = calfStore.getAll(), cows = cowStore.getAll();
    let count = 0, failure: unknown;
    const confirmed = (row: any) => row.cloudSyncPending === false &&
      typeof row.cloudUpdatedAt === 'string' && Number.isFinite(Date.parse(row.cloudUpdatedAt)) && !row.deletedAt;
    const commit = () => {
      if (calves.readyState !== 'done' || cows.readyState !== 'done') return;
      try {
        assertAnimalSyncContext(context);
        for (const cow of cows.result) {
          if (!cow.sourceCalfSyncId || !confirmed(cow)) continue;
          const proof = matchingPromotionSource(calves.result,cow);
          if (proof.conflict || !proof.source) continue;
          const calf = calves.result.find(row => row.id === proof.source!.id);
          if (!calf || !confirmed(calf) || calf.managementStatus !== '牛台帳へ移行済み' ||
              cows.result.filter(row => sameAnimalUid(row.animalUid,calf.animalUid) ||
                row.sourceCalfSyncId === promotionSourceSyncId(calf)).length !== 1) continue;
          if ((cow.sourceCalfId !== undefined && cow.sourceCalfId !== calf.id) ||
              (calf.promotedCattleId !== undefined && calf.promotedCattleId !== cow.id)) continue;
          if (cow.sourceCalfId === undefined) cowStore.put({...cow,sourceCalfId:calf.id});
          if (calf.promotedCattleId === undefined) calfStore.put({...calf,promotedCattleId:cow.id});
          if (cow.sourceCalfId === undefined || calf.promotedCattleId === undefined) count++;
        }
      } catch (error) { failure = error; tx.abort(); }
    };
    calves.onsuccess = commit; cows.onsuccess = commit;
    tx.oncomplete = () => { try { assertAnimalSyncContext(context); resolve(count); } catch(error) { reject(error); } };
    tx.onabort = () => reject(failure ?? tx.error ?? new Error('移行元と移行先の照合を中止しました。'));
  });
}
