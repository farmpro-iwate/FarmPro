import { uidExecutionFarm } from './animalUidExecutionFence';
import { withFarmRequest } from './farmRequestGate';
import { currentFarmId } from './farmContext';
import { runtimeRoot, safeId, strictRead } from './accountLifecycle';

type Row = { id: string; animalUid?: string; sourceCalfSyncId?: string; identificationNumber?: string;
  birthday?: string; deletedAt?: string; managementStatus?: string };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const uid = (v: unknown) => typeof v === 'string' && uuid.test(v) ? v.toLowerCase() : '';
const full = (v: unknown) => typeof v === 'string' && /^\d{10}$/.test(v.trim()) ? v.trim() : '';
const sameUid = (a: Row,b: Row) => Boolean(uid(a.animalUid) && uid(a.animalUid) === uid(b.animalUid));
const sameFull = (a: Row,b: Row) => Boolean(full(a.identificationNumber) && full(a.identificationNumber) === full(b.identificationNumber));
const validSource = (v: unknown): v is string => typeof v === 'string' && /^(?:manual-calf:|calving:)\S+$/.test(v);
const queues = new Map<string, Promise<void>>();

/** Serialize both ledgers for a farm, including internal callers outside HTTP. */
export async function withAnimalLedgerWriteLock<T>(action: () => Promise<T>): Promise<T> {
  const farmId=currentFarmId() || 'farm-demo';
  if(uidExecutionFarm(farmId))return withFarmRequest(farmId,()=>localAnimalLedgerWriteLock(action));
  return localAnimalLedgerWriteLock(action);
}
async function localAnimalLedgerWriteLock<T>(action:()=>Promise<T>):Promise<T>{
  const key = runtimeRoot() + '\0' + (currentFarmId() || 'farm-demo');
  const prior = queues.get(key) || Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const tail = prior.then(() => gate);
  queues.set(key, tail);
  await prior;
  try { return await action(); }
  finally { release(); if (queues.get(key) === tail) queues.delete(key); }
}
async function otherRows(file: 'calves-sync.json' | 'cattle-record-sync.json'): Promise<Row[]> {
  const farmId = currentFarmId() || 'farm-demo';
  if (!safeId(farmId)) throw new Error('ANIMAL_PROMOTION_CONFLICT');
  const value = await strictRead(runtimeRoot(), `farms/${farmId}/${file}`, true);
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some(row => !row || typeof row.id !== 'string' || !row.id.trim())) {
    throw new Error('ANIMAL_PROMOTION_CONFLICT');
  }
  return value;
}

/** Cattle may share a calf UID only with a verified, immutable source cloud ID.
 * Existing legacy cattle must never adopt an unreviewed new link.
 */
export async function verifyCattlePromotionIdentity(input: Row, existing?: Row): Promise<string | undefined> {
  const supplied = input.sourceCalfSyncId;
  const stored = existing?.sourceCalfSyncId;
  if ((supplied !== undefined && !validSource(supplied)) ||
      (stored !== undefined && !validSource(stored)) ||
      (stored !== undefined && supplied !== undefined && stored !== supplied) ||
      (existing && stored === undefined && supplied !== undefined)) throw new Error('ANIMAL_PROMOTION_CONFLICT');
  const source = stored ?? supplied;
  if (!input.animalUid && source === undefined) return undefined; // legacy path unchanged
  if (!uid(input.animalUid)) throw new Error('ANIMAL_PROMOTION_CONFLICT');
  const calves = await otherRows('calves-sync.json');
  const candidates = calves.filter(row => sameUid(row,input) || sameFull(row,input) || row.id === source);
  if (source === undefined) {
    if (candidates.length) throw new Error('ANIMAL_PROMOTION_CONFLICT');
    return undefined;
  }
  const calf = candidates.length === 1 ? candidates[0] : undefined;
  if (!calf || calf.id !== source || !sameUid(calf,input) || calf.deletedAt) throw new Error('ANIMAL_PROMOTION_SOURCE_REQUIRED');
  if (!existing && (calf.managementStatus === '販売済み' || calf.managementStatus === '死亡・その他')) throw new Error('ANIMAL_PROMOTION_CONFLICT');
  if (!existing && ((full(calf.identificationNumber) && full(input.identificationNumber) &&
      !sameFull(calf,input)) || (calf.birthday && input.birthday && calf.birthday !== input.birthday))) {
    throw new Error('ANIMAL_PROMOTION_CONFLICT');
  }
  return source;
}

/** A calf can be queued before the matching cattle is uploaded. Once cattle exists,
 * preserve its original calf, even if the cattle later becomes a tombstone. */
export async function verifyCalfPromotionIdentity(input: Row, existing?: Row, deleting = false): Promise<void> {
  if (input.animalUid === undefined) return; // no inferred migration of legacy records
  if (existing?.managementStatus === '牛台帳へ移行済み' && (deleting || input.deletedAt || input.managementStatus !== '牛台帳へ移行済み')) {
    throw new Error('ANIMAL_PROMOTION_CONFLICT');
  }
  const cattle = await otherRows('cattle-record-sync.json');
  const candidates = cattle.filter(row => sameUid(row,input) || sameFull(row,input) || row.sourceCalfSyncId === input.id);
  if (!candidates.length) return;
  const cow = candidates.length === 1 ? candidates[0] : undefined;
  if (!cow || cow.sourceCalfSyncId !== input.id || !sameUid(cow,input) || !existing || deleting || input.deletedAt) {
    throw new Error('ANIMAL_PROMOTION_CONFLICT');
  }
}
