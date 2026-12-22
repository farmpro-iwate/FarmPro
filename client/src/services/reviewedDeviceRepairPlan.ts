import type { FarmProBackup } from '../storage/backup';
import type { StoredRecord } from '../storage/types';
import { sumPortableFeedCosts } from './feedAllocationIdentity';

type Rows = FarmProBackup['stores'];
type Duplicate = { kind: 'calf' | 'master'; syncId: string; keepId: number; obsoleteId: number; revision: string };
type FeedAck = { kind: 'feed'; syncId: string; localId: string; revision: string };
export type RepairAction = Duplicate | FeedAck;
export type ReviewedDeviceRepairPlan = {
  format: 'farmpro-reviewed-device-repair-v1' | 'farmpro-reviewed-device-repair-v2';
  farmId: string;
  sourceSha256: string;
  actions: RepairAction[];
};
export type RepairCloud = { calves: StoredRecord[]; masters: StoredRecord[]; feedInventory: StoredRecord[] };
export type RepairChange = { store: keyof RepairCloud; before: StoredRecord; after?: StoredRecord };
const fail = (): never => { throw new Error('照合条件が一致しません。端末記録は変更せず、最新の照合データを確認してください。'); };
const obj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown) => typeof v === 'string' ? v : '';
const time = (v: unknown) => typeof v === 'string' && Number.isFinite(Date.parse(v)) ? Date.parse(v) : NaN;
const str = (v: unknown, max = 300): v is string => typeof v === 'string' && !!v.trim() && v === v.trim() && v.length <= max;
const numericId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const order = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
function stable(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(stable);
  if (typeof v === 'number' && !Number.isFinite(v)) return fail();
  if (typeof v === 'bigint' || typeof v === 'function' || typeof v === 'symbol') return fail();
  if (!obj(v)) return v;
  if (Object.prototype.toString.call(v) !== '[object Object]') return fail();
  return Object.fromEntries(Object.keys(v).sort(order).map(k => [k, stable(v[k])]));
}
const content = (v: unknown) => JSON.stringify(stable(v));
const equal = (a: unknown, b: unknown) => content(a) === content(b);
const keysAre = (v: Record<string, unknown>, keys: string[]) =>
  equal(Object.keys(v).sort(order), [...keys].sort(order));
function without(r: StoredRecord, fields: string[]) {
  return Object.fromEntries(Object.entries(r).filter(([k, v]) => !fields.includes(k) && v !== undefined));
}

/** All stores, original IDs/types and operational metadata are included.
 * The file is only a review instruction, never a replacement data source. */
export function exactRepairStores(stores: Rows): string {
  return content(Object.fromEntries(Object.entries(stores).map(([name, rows]) =>
    [name, [...rows].sort((a, b) => order(JSON.stringify(a.id), JSON.stringify(b.id)))])));
}
/** In v2 only the two observed bookkeeping timestamps of the farm-settings
 * row can change when the app loads without a business edit. Do not ignore
 * any other row/field, malformed timestamp, ID, or cloud record revision.
 * Keep exactRepairStores for the transactional guard and full archive. */
function repairSourceStores(stores: Rows, format: ReviewedDeviceRepairPlan['format']): string {
  if (format === 'farmpro-reviewed-device-repair-v1') return exactRepairStores(stores);
  const metadata = stores.metadata.map(row => {
    if (row.id !== 'farm-settings') return row;
    const copy = { ...row };
    for (const key of ['updatedAt', 'cloudUpdatedAt']) {
      const value = copy[key];
      if (typeof value === 'string' && Number.isFinite(Date.parse(value)) &&
          new Date(value).toISOString() === value) delete copy[key];
    }
    return copy;
  });
  return exactRepairStores({ ...stores, metadata });
}
export async function repairSourceHash(stores: Rows, format: ReviewedDeviceRepairPlan['format'] = 'farmpro-reviewed-device-repair-v1'): Promise<string> {
  if (!globalThis.crypto?.subtle) throw new Error('この環境では安全な照合値を作成できません。');
  const result = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(repairSourceStores(stores, format)));
  return Array.from(new Uint8Array(result), v => v.toString(16).padStart(2, '0')).join('');
}

export function parseReviewedDeviceRepairPlan(raw: string): ReviewedDeviceRepairPlan {
  if (raw.length > 20000) return fail();
  const v: unknown = JSON.parse(raw);
  if (!obj(v) || !keysAre(v, ['format', 'farmId', 'sourceSha256', 'actions']) ||
    (v.format !== 'farmpro-reviewed-device-repair-v1' && v.format !== 'farmpro-reviewed-device-repair-v2') || !str(v.farmId) ||
    typeof v.sourceSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(v.sourceSha256) ||
    !Array.isArray(v.actions) || !v.actions.length || v.actions.length > 8) return fail();
  const actions: RepairAction[] = []; const seen = new Set<string>();
  for (const a of v.actions) {
    if (!obj(a) || !str(a.syncId) || !Number.isFinite(time(a.revision))) return fail();
    const rev = a.revision as string;
    if (a.kind === 'feed' && keysAre(a, ['kind', 'syncId', 'localId', 'revision']) && str(a.localId)) {
      actions.push({ kind: 'feed', syncId: a.syncId, localId: a.localId, revision: rev });
    } else if ((a.kind === 'calf' || a.kind === 'master') &&
      keysAre(a, ['kind', 'syncId', 'keepId', 'obsoleteId', 'revision']) &&
      numericId(a.keepId) && numericId(a.obsoleteId) && a.keepId !== a.obsoleteId) {
      actions.push({ kind: a.kind, syncId: a.syncId, keepId: a.keepId, obsoleteId: a.obsoleteId, revision: rev });
    } else return fail();
    const key = a.kind + ':' + a.syncId;
    if (seen.has(key)) return fail();
    seen.add(key);
  }
  return { format: v.format, farmId: v.farmId, sourceSha256: v.sourceSha256, actions };
}
function one(rows: StoredRecord[], id: string | number): StoredRecord {
  const found = rows.filter(r => r.id === id);
  if (found.length !== 1) return fail();
  return found[0];
}
function noLocalWrite(r: StoredRecord) {
  return !r.deletedAt && !Object.entries(r).some(([k, v]) =>
    (/Sync(?:FreeEdit|Delete)?Pending$/.test(k) && v === true) ||
    (k.startsWith('animalSync') && v !== undefined) ||
    (k === 'syncWarning' && !!v));
}
function remoteFor(rows: StoredRecord[], a: RepairAction) {
  if (!Array.isArray(rows) || rows.some(r => !r || !str(r.id)) ||
      new Set(rows.map(r => r.id)).size !== rows.length) return fail();
  const r = one(rows, a.syncId);
  if (r.deletedAt || r.cloudUpdatedAt !== a.revision) return fail();
  return r;
}
function duplicate(rows: StoredRecord[], a: Duplicate, field: 'syncId' | 'syncRecordId') {
  const matching = rows.filter(r => r[field] === a.syncId);
  if (matching.length !== 2) return fail();
  const keep = one(matching, a.keepId), obsolete = one(matching, a.obsoleteId);
  if (!noLocalWrite(keep) || !noLocalWrite(obsolete) ||
      keep.cloudUpdatedAt !== a.revision || !(time(obsolete.cloudUpdatedAt) < time(keep.cloudUpdatedAt))) return fail();
  return { keep, obsolete };
}

// The same optional-field/legacy alias conventions as the existing calf
// record-sync ACK comparator. All unrecognized business fields remain strict.
function calfBusiness(r: StoredRecord) {
  const fields = without(r, ['id', 'syncRecordId', 'cloudUpdatedAt', 'cloudSyncPending', 'syncWarning', 'promotedCattleId', 'deletedAt']);
  const strings = ['calvingId', 'calfNumber', 'temporaryCalfNumber', 'identificationNumber',
    'name', 'birthday', 'sex', 'motherName', 'motherCowId', 'motherCowName', 'breedingMethod',
    'breedingId', 'geneticMotherCowId', 'geneticMotherCowName', 'recipientCowId', 'recipientCowName',
    'sireName', 'weaningPlannedDate', 'weaningDate', 'milkEndDate', 'motherSeparationDate', 'promotedAt', 'note'];
  for (const key of strings) fields[key] = r[key] ?? '';
  fields.birthday = r.birthday || r.birthDate || '';
  fields.calfNumber = r.calfNumber || r.earTag || '';
  fields.note = r.note ?? r.memo ?? '';
  for (const [alias, original] of [['birthDate', 'birthday'], ['earTag', 'calfNumber'], ['memo', 'note']]) {
    if (r[alias] === undefined || r[alias] === fields[original]) delete fields[alias];
  }
  for (const key of ['startWeight', 'currentWeight', 'elapsedDays', 'milkAmount', 'starterAmount', 'weaningWeight', 'weaningStarterAmount']) {
    const value = Number(r[key] ?? 0);
    if (!Number.isFinite(value)) return fail();
    fields[key] = value;
  }
  fields.feedingMethod = r.feedingMethod ?? '人工哺育';
  fields.weaningStatus = r.weaningStatus ?? '離乳前';
  fields.managementStatus = r.managementStatus ?? '育成中';
  return fields;
}
const tags = (r: StoredRecord) => ['earTag', 'calfNumber', 'temporaryCalfNumber', 'identificationNumber'].map(k => text(r[k]).trim()).filter(Boolean);
function assertNoObsoleteReference(stores: Rows, store: 'calves' | 'masters', obsolete: StoredRecord, syncId: string) {
  const matchesId = (v: unknown) => (typeof v === 'string' || typeof v === 'number') && String(v) === String(obsolete.id);
  function walk(v: unknown, source: string, field = '', parent?: Record<string, unknown>) {
    if (Array.isArray(v)) { for (const x of v) walk(x, source, field, parent); return; }
    if (obj(v)) { for (const [k, x] of Object.entries(v)) walk(x, source, k, v); return; }
    if (!matchesId(v)) return;
    if (store === 'masters') {
      if (/(master.*id|master.*key)/i.test(field)) fail();
      return;
    }
    if (/calf.*ids?$/i.test(field)) fail();
    if (field !== 'animalId') return;
    if (parent?.animalType === 'cattle') return; // independently scoped numeric cattle keys
    if (parent?.animalType !== 'calf') return fail();
    // Sender-local allocation keys can collide with a different calf. Do not
    // rewrite them: only allow an independently identified OTHER animal.
    const tag = text(parent.earTag || parent.animalEarTag).trim();
    const name = text(parent.animalName);
    const possible = stores.calves.filter(r => !r.deletedAt && tags(r).includes(tag));
    if (!tag || possible.length !== 1 || possible[0].syncRecordId === syncId) return fail();
    // Old feed snapshots may contain the other calf's former name. Keep the
    // original evidence (and any ambiguity) rather than resolving it here.
    if (source !== 'feedInventory' && (name ? text(possible[0].name) !== name : !/^\d{10}$/.test(tag))) return fail();
  }
  for (const [name, rows] of Object.entries(stores)) {
    for (const row of rows) {
      if (name === store && row.id === obsolete.id) continue;
      walk(row, name);
    }
  }
}
function calfChanges(stores: Rows, a: Duplicate, cloud: StoredRecord): RepairChange[] {
  const { keep, obsolete } = duplicate(stores.calves, a, 'syncRecordId');
  if ([keep, obsolete, cloud].some(r => r.animalUid !== undefined || r.promotedCattleId || r.promotedAt ||
       r.managementStatus !== '育成中' || r.deletedAt) ||
      keep.createdAt !== obsolete.createdAt || !Number.isFinite(time(keep.createdAt)) ||
      keep.calvingId !== obsolete.calvingId || keep.identificationNumber !== obsolete.identificationNumber ||
      keep.calfNumber !== obsolete.calfNumber || keep.sex !== obsolete.sex ||
      !(str(keep.calvingId) || /^\d{10}$/.test(text(keep.identificationNumber))) ||
      !equal(calfBusiness(keep), calfBusiness(cloud))) return fail();
  if (str(keep.calvingId) && text(keep.birthday || keep.birthDate) !== text(obsolete.birthday || obsolete.birthDate)) return fail();
  assertNoObsoleteReference(stores, 'calves', obsolete, a.syncId);
  // Re-run the existing portable cost resolver with and without the obsolete
  // row. No previously resolved retained animal may lose/change its costs.
  const remaining = stores.calves.filter(r => r.id !== obsolete.id);
  const result = (rows: StoredRecord[], r: StoredRecord) => {
    try { return sumPortableFeedCosts(stores.feedInventory as unknown as Parameters<typeof sumPortableFeedCosts>[0],
      rows, 'calf', String(r.id)); } catch { return null; }
  };
  for (const r of remaining) {
    const before = result(stores.calves, r), after = result(remaining, r);
    if (before !== null && before !== after) return fail();
  }
  // The newer original is retained byte-for-byte; the obsolete original
  // remains in the separately verified pre-repair backup.
  return [{ store: 'calves', before: obsolete }];
}
function masterChanges(stores: Rows, a: Duplicate, cloud: StoredRecord): RepairChange[] {
  const { keep, obsolete } = duplicate(stores.masters, a, 'syncId');
  const excluded = ['id','legacyId','syncId','cloudUpdatedAt','createdAt','updatedAt','cloudSyncPending','masterSyncPending','masterSyncFreeEditPending','deletedAt'];
  const expected = without(cloud, excluded);
  if (!str(cloud.name) || !str(cloud.category) || cloud.active !== true) return fail();
  const complex = ['code','autoCalculateWithdrawal'];
  const after = { ...keep };
  for (const row of [keep, obsolete]) {
    const local = without(row, excluded);
    if (!equal(Object.fromEntries(Object.entries(local).filter(([k]) => !complex.includes(k))),
        Object.fromEntries(Object.entries(expected).filter(([k]) => !complex.includes(k))))) return fail();
    for (const k of complex) {
      if (local[k] !== undefined && !equal(local[k], expected[k])) return fail();
    }
  }
  for (const key of complex) {
    if (after[key] === undefined && expected[key] !== undefined) {
      if (!equal(obsolete[key], expected[key])) return fail();
      if (key === 'code' ? typeof expected[key] !== 'string' : typeof expected[key] !== 'boolean') return fail();
      after[key] = expected[key];
    }
  }
  if (!equal(without(after, excluded), expected)) return fail();
  assertNoObsoleteReference(stores, 'masters', obsolete, a.syncId);
  return [{ store: 'masters', before: obsolete },
    ...(!equal(after, keep) ? [{ store: 'masters' as const, before: keep, after }] : [])];
}
function feedBusiness(r: StoredRecord) {
  const f = without(r, ['id','syncRecordId','cloudUpdatedAt','cloudSyncPending','createdAt','updatedAt','deletedAt']);
  if (obj(f.costing)) {
    const { calculatedAt: _time, ...costing } = f.costing;
    f.costing = costing;
  }
  return f;
}
function feedChanges(stores: Rows, a: FeedAck, cloud: StoredRecord): RepairChange[] {
  const local = one(stores.feedInventory, a.localId);
  if (local.syncRecordId !== a.syncId || stores.feedInventory.filter(r => r.syncRecordId === a.syncId).length !== 1 ||
      local.cloudSyncPending !== true || local.deletedAt || local.transactionType !== '出庫' ||
      !obj(local.costing) || !obj(cloud.costing) ||
      (local.cloudUpdatedAt !== undefined && local.cloudUpdatedAt !== a.revision) ||
      !noLocalWrite({ ...local, cloudSyncPending: false }) ||
      !equal(feedBusiness(local), feedBusiness(cloud))) return fail();
  return [{ store: 'feedInventory', before: local,
    after: { ...local, cloudUpdatedAt: a.revision, cloudSyncPending: false } }];
}
/** Read-only computation. Package values never become row contents. */
export function planReviewedDeviceRepair(stores: Rows, plan: ReviewedDeviceRepairPlan, cloud: RepairCloud): RepairChange[] {
  const changes: RepairChange[] = [];
  const touched = new Set<string>();
  for (const a of plan.actions) {
    const group = a.kind === 'feed' ? feedChanges(stores, a, remoteFor(cloud.feedInventory, a)) :
      a.kind === 'calf' ? calfChanges(stores, a, remoteFor(cloud.calves, a)) :
      masterChanges(stores, a, remoteFor(cloud.masters, a));
    for (const change of group) {
      const key = change.store + ':' + JSON.stringify(change.before.id);
      if (touched.has(key)) return fail();
      touched.add(key); changes.push(change);
    }
  }
  const targets = new Set(changes.map(r => r.store + ':' + JSON.stringify(r.before.id)));
  // No repair while any other record or linked recovery queue is pending.
  for (const [name, rows] of Object.entries(stores)) for (const row of rows) {
    if (name === 'metadata' && (String(row.id).startsWith('supply-linked-sync:') ||
      row.id === 'supply-inventory-sync-v1' && (!Array.isArray(row.pending) || row.pending.length))) return fail();
    if (!targets.has(name + ':' + JSON.stringify(row.id)) && Object.entries(row).some(([k,v]) =>
      /Sync(?:FreeEdit|Delete)?Pending$/.test(k) && v === true)) return fail();
  }
  return changes;
}
