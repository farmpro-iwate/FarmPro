import { requirePaidFeature } from '../plans/feature-gate';
import { createFarmProBackup, type FarmProBackup } from '../storage/backup';
import { parseFarmProBackupJson } from '../storage/backup-import';
import { restoreFarmProBackup } from '../storage/backup-restore';
import { withoutRecordSyncRetryMetadata } from './recordSyncRetry';
import type { StoreName, StoredRecord } from '../storage/types';
import { downloadLatestCloudSnapshot, uploadCloudSnapshot } from './cloudClient';
import { getStoredAuthUser } from './authClient';
import { buildSafeSyncMergeCandidate } from './syncLosslessMerge';

export type SyncDirection = 'cloud-newer' | 'local-newer' | 'same' | 'cloud-empty' | 'conflict';

export type SyncStoreDiff = {
  storeName: StoreName;
  localOnly: number;
  cloudOnly: number;
  changed: number;
  localOnlyIds: string[];
  cloudOnlyIds: string[];
  changedIds: string[];
};

export type DeviceSyncPreview = {
  direction: SyncDirection;
  localRecordCount: number;
  cloudRecordCount: number;
  localUpdatedAt: string | null;
  cloudUpdatedAt: string | null;
  cloudSavedAt: string | null;
  cloudRevision: number | null;
  cloudBackup: FarmProBackup | null;
  differences: SyncStoreDiff[];
};

const SYNC_BASE_FINGERPRINT_KEY = 'farmpro.syncBaseFingerprint';
const CLOUD_REVISION_KEY = 'farmpro.cloudRevision';
const LOCAL_CHANGE_PENDING_KEY = 'farmpro.localChangePending';
const MAX_DIFF_IDS_PER_GROUP = 20;
const INTERNAL_SYNC_STORES = new Set<StoreName>(['metadata']);

function scopedKey(baseKey: string): string {
  const farmId = String(getStoredAuthUser()?.farmId || '').trim();
  return farmId ? `${baseKey}.${encodeURIComponent(farmId)}` : `${baseKey}.anonymous`;
}

export function markLocalChangePending(): void {
  window.localStorage.setItem(scopedKey(LOCAL_CHANGE_PENDING_KEY), new Date().toISOString());
}

export function clearLocalChangePending(): void {
  window.localStorage.removeItem(scopedKey(LOCAL_CHANGE_PENDING_KEY));
}

export function hasLocalChangePending(): boolean {
  return Boolean(window.localStorage.getItem(scopedKey(LOCAL_CHANGE_PENDING_KEY)));
}

function countRecords(backup: FarmProBackup): number {
  return Object.entries(backup.stores).reduce(
    (total, [storeName, records]) => total + (INTERNAL_SYNC_STORES.has(storeName as StoreName) ? 0 : records.length),
    0,
  );
}

function latestRecordUpdatedAt(backup: FarmProBackup): string | null {
  let latest: string | null = null;
  for (const [storeName, records] of Object.entries(backup.stores)) {
    if (INTERNAL_SYNC_STORES.has(storeName as StoreName)) continue;
    for (const record of records) {
      const updatedAt = typeof record.updatedAt === 'string' ? record.updatedAt : null;
      if (!updatedAt) continue;
      if (!latest || updatedAt > latest) latest = updatedAt;
    }
  }
  return latest;
}

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).sort(([left], [right]) => left.localeCompare(right)).map(([key, item]) => [key, stableValue(item)]));
}

// These are transport state, not farm record content. Differences must not
// block syncing an otherwise identical record.
function syncComparableRecord(record: StoredRecord): Record<string, unknown> {
  const { cloudUpdatedAt: _cloudUpdatedAt, cloudSyncPending: _cloudSyncPending, ...content } = record;
  return withoutRecordSyncRetryMetadata(content);
}

export function areSyncRecordsEquivalent(left: StoredRecord, right: StoredRecord): boolean {
  return stableRecordContent(left) === stableRecordContent(right);
}

function stableRecordContent(record: StoredRecord): string {
  return JSON.stringify(stableValue(syncComparableRecord(record)));
}

function stableSnapshotContent(backup: FarmProBackup): string {
  // Version 5 only adds activityRecords. Until the first activity is saved,
  // retain the exact version-4 fingerprint, including the absent store key,
  // so an installed device keeps its previously confirmed sync baseline.
  const emptyActivityUpgrade = (backup.schemaVersion === 4 || backup.schemaVersion === 5) &&
    backup.stores.activityRecords.length === 0;
  const stores = Object.entries(backup.stores)
    .filter(([storeName]) => !INTERNAL_SYNC_STORES.has(storeName as StoreName) &&
      !(emptyActivityUpgrade && storeName === 'activityRecords'))
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([storeName, records]) => [storeName, [...records].sort((left, right) => String(left.id).localeCompare(String(right.id))).map((record) => stableValue(syncComparableRecord(record)))]);
  return JSON.stringify({ format: backup.format, schemaVersion: emptyActivityUpgrade ? 4 : backup.schemaVersion, stores });
}

function compareBackupRecords(localBackup: FarmProBackup, cloudBackup: FarmProBackup): SyncStoreDiff[] {
  const differences: SyncStoreDiff[] = [];
  for (const storeName of Object.keys(localBackup.stores) as StoreName[]) {
    if (INTERNAL_SYNC_STORES.has(storeName)) continue;
    const localById = new Map(localBackup.stores[storeName].map((record) => [String(record.id), record]));
    const cloudById = new Map(cloudBackup.stores[storeName].map((record) => [String(record.id), record]));
    const localOnlyIds: string[] = [];
    const cloudOnlyIds: string[] = [];
    const changedIds: string[] = [];
    let localOnly = 0;
    let cloudOnly = 0;
    let changed = 0;
    for (const [id, localRecord] of localById) {
      const cloudRecord = cloudById.get(id);
      if (!cloudRecord) {
        localOnly += 1;
        if (localOnlyIds.length < MAX_DIFF_IDS_PER_GROUP) localOnlyIds.push(id);
        continue;
      }
      if (stableRecordContent(localRecord) !== stableRecordContent(cloudRecord)) {
        changed += 1;
        if (changedIds.length < MAX_DIFF_IDS_PER_GROUP) changedIds.push(id);
      }
    }
    for (const id of cloudById.keys()) {
      if (!localById.has(id)) {
        cloudOnly += 1;
        if (cloudOnlyIds.length < MAX_DIFF_IDS_PER_GROUP) cloudOnlyIds.push(id);
      }
    }
    if (localOnly > 0 || cloudOnly > 0 || changed > 0) {
      differences.push({ storeName, localOnly, cloudOnly, changed, localOnlyIds, cloudOnlyIds, changedIds });
    }
  }
  return differences;
}

function fallbackFingerprint(content: string): string {
  let hashA = 0x811c9dc5;
  let hashB = 0x01000193;
  for (let index = 0; index < content.length; index += 1) {
    const code = content.charCodeAt(index);
    hashA ^= code;
    hashA = Math.imul(hashA, 0x01000193);
    hashB ^= code + index;
    hashB = Math.imul(hashB, 0x811c9dc5);
  }
  return `${(hashA >>> 0).toString(16).padStart(8, '0')}${(hashB >>> 0).toString(16).padStart(8, '0')}`;
}

async function fingerprintBackup(backup: FarmProBackup): Promise<string> {
  const content = stableSnapshotContent(backup);
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return fallbackFingerprint(content);

  const bytes = new TextEncoder().encode(content);
  const digest = await subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest)).map((value) => value.toString(16).padStart(2, '0')).join('');
}

function getSyncBaseFingerprint(): string | null {
  return window.localStorage.getItem(scopedKey(SYNC_BASE_FINGERPRINT_KEY));
}

function setSyncBaseFingerprint(fingerprint: string): void {
  window.localStorage.setItem(scopedKey(SYNC_BASE_FINGERPRINT_KEY), fingerprint);
}

export function isDeviceSyncInitialized(): boolean {
  return Boolean(getSyncBaseFingerprint());
}

export function getKnownCloudRevision(): number | null {
  const raw = window.localStorage.getItem(scopedKey(CLOUD_REVISION_KEY));
  if (!raw) return null;
  const revision = Number(raw);
  return Number.isInteger(revision) && revision > 0 ? revision : null;
}

function setKnownCloudRevision(revision: number): void {
  window.localStorage.setItem(scopedKey(CLOUD_REVISION_KEY), String(revision));
}

async function determineDirection(localBackup: FarmProBackup, cloudBackup: FarmProBackup): Promise<SyncDirection> {
  const [localFingerprint, cloudFingerprint] = await Promise.all([fingerprintBackup(localBackup), fingerprintBackup(cloudBackup)]);
  if (localFingerprint === cloudFingerprint) {
    setSyncBaseFingerprint(localFingerprint);
    return 'same';
  }
  const baseFingerprint = getSyncBaseFingerprint();
  if (baseFingerprint) {
    if (baseFingerprint === cloudFingerprint) return 'local-newer';
    if (baseFingerprint === localFingerprint) return 'cloud-newer';
    return 'conflict';
  }
  const localUpdatedAt = latestRecordUpdatedAt(localBackup);
  const cloudUpdatedAt = latestRecordUpdatedAt(cloudBackup);
  if (!cloudUpdatedAt) return 'local-newer';
  if (!localUpdatedAt) return 'cloud-newer';
  return localUpdatedAt > cloudUpdatedAt ? 'local-newer' : 'cloud-newer';
}

export async function getDeviceSyncPreview(): Promise<DeviceSyncPreview> {
  requirePaidFeature('multiDeviceSync');
  const localBackup = await createFarmProBackup(__APP_VERSION__);
  const stored = await downloadLatestCloudSnapshot();
  const localUpdatedAt = latestRecordUpdatedAt(localBackup);
  if (!stored) {
    return { direction: 'cloud-empty', localRecordCount: countRecords(localBackup), cloudRecordCount: 0, localUpdatedAt, cloudUpdatedAt: null, cloudSavedAt: null, cloudRevision: null, cloudBackup: null, differences: [] };
  }
  const cloudBackup = parseFarmProBackupJson(JSON.stringify(stored.snapshot));
  const cloudUpdatedAt = latestRecordUpdatedAt(cloudBackup);
  const direction = await determineDirection(localBackup, cloudBackup);
  if (direction === 'same') setKnownCloudRevision(stored.revision);
  return { direction, localRecordCount: countRecords(localBackup), cloudRecordCount: countRecords(cloudBackup), localUpdatedAt, cloudUpdatedAt, cloudSavedAt: stored.savedAt, cloudRevision: stored.revision, cloudBackup, differences: compareBackupRecords(localBackup, cloudBackup) };
}

export async function pushLocalToCloud() {
  requirePaidFeature('multiDeviceSync');
  const localBackup = await createFarmProBackup(__APP_VERSION__);
  const remote = await downloadLatestCloudSnapshot();
  let uploadBackup = localBackup;
  if (remote) {
    const cloudBackup = parseFarmProBackupJson(JSON.stringify(remote.snapshot));
    const emptyActivityUpgrade = localBackup.schemaVersion === 5 && cloudBackup.schemaVersion === 4 &&
      cloudBackup.stores.activityRecords.length === 0;
    // Validate farm identity and schema even when no business-record differences
    // exist. A revision check alone does not protect against cross-farm uploads.
    if (!localBackup.farm?.id || localBackup.farm.id !== cloudBackup.farm?.id ||
        (localBackup.schemaVersion !== cloudBackup.schemaVersion && !emptyActivityUpgrade)) {
      throw new Error('農場IDまたはデータ形式が一致しません。クラウドへの全件送信を中止しました。');
    }
    const risks = compareBackupRecords(localBackup, cloudBackup);
    if (risks.some(diff => diff.cloudOnly > 0 || diff.changed > 0)) {
      // Only allow an in-memory union when the strict merge preflight certifies
      // that no protected records, identity conflicts or farm mismatches exist.
      const candidate = buildSafeSyncMergeCandidate(localBackup, cloudBackup);
      if (!candidate) {
        throw new Error('クラウドにこの端末と異なる記録があります。全件上書きせず、個別の照合が必要です。');
      }
      uploadBackup = candidate;
    }
  }
  const result = await uploadCloudSnapshot(uploadBackup, remote?.revision ?? null);
  setKnownCloudRevision(result.revision);
  if (uploadBackup === localBackup) {
    setSyncBaseFingerprint(await fingerprintBackup(localBackup));
    clearLocalChangePending();
  } else {
    // The local device has not yet received cloud-only records.
    // Do not falsely mark its state as synchronized.
    markLocalChangePending();
  }
  return result;
}

export async function pushLocalChangesToCloudSafely() {
  requirePaidFeature('multiDeviceSync');

  if (!isDeviceSyncInitialized()) {
    throw new Error('複数端末同期の初期確認が済んでいません。同期画面で状態を確認してください。');
  }

  const preview = await getDeviceSyncPreview();
  if (preview.direction === 'same') {
    clearLocalChangePending();
    return null;
  }

  if (preview.direction === 'cloud-empty') {
    return pushLocalToCloud();
  }

  if (preview.direction !== 'local-newer' || preview.cloudRevision === null) {
    throw new Error('別の端末にも新しい変更があります。クラウドへ自動上書きせず、複数端末同期画面で確認してください。');
  }

  // Recheck the current cloud contents immediately before upload.
  // A previously observed direction is not sufficient to authorize replacement.
  return pushLocalToCloud();
}

/**
 * Full snapshots do not acknowledge per-record mutations.
 * Until the two sync protocols share a revision, fail closed when a local
 * record is still waiting for its own record-sync acknowledgement.
 */
function assertSnapshotReceiveHasNoPendingWrites(backup: FarmProBackup): void {
  for (const storeName of Object.keys(backup.stores) as StoreName[]) {
    for (const row of backup.stores[storeName] as StoredRecord[]) {
      const hasPending = row.cloudSyncPending === true ||
        row.calvingSyncFreeEditPending === true ||
        row.masterSyncFreeEditPending === true ||
        Object.entries(row).some(([field, value]) =>
          (field.endsWith('SyncPending') || field.endsWith('SyncDeletePending')) && value === true,
        );
      if (hasPending) {
        throw new Error('端末に未送信の個別記録があるため、クラウド全体受信を中止しました。');
      }
    }
  }
}

export async function pullCloudToLocal(backup: FarmProBackup, revision: number): Promise<void> {
  requirePaidFeature('multiDeviceSync');
  const validated = parseFarmProBackupJson(JSON.stringify(backup));
  const local = await createFarmProBackup(__APP_VERSION__);
  assertSnapshotReceiveHasNoPendingWrites(local);
  const risks = compareBackupRecords(local, validated);
  if (risks.some(diff => diff.localOnly > 0 || diff.changed > 0)) {
    throw new Error('この端末にクラウドと異なる記録があります。全件置換せず、安全な差分照合が必要です。');
  }
  // Re-check under the same IndexedDB readwrite transaction that performs
  // the replacement. This also blocks a local save arriving after the first
  // snapshot inspection, without trusting a stale earlier backup.
  await restoreFarmProBackup(validated, current => {
    const liveLocal = { ...local, stores: current };
    assertSnapshotReceiveHasNoPendingWrites(liveLocal);
    // A concurrent formal save may already be ACKed and have no pending flag.
    // It must still never be replaced using an outdated earlier preview.
    const changedSincePreview = compareBackupRecords(local, liveLocal);
    if (changedSincePreview.some(diff =>
      diff.localOnly > 0 || diff.cloudOnly > 0 || diff.changed > 0)) {
      throw new Error('受信前の確認後に端末データが変更されました。全体受信を中止しました。');
    }
  });
  setKnownCloudRevision(revision);
  setSyncBaseFingerprint(await fingerprintBackup(validated));
  clearLocalChangePending();
}
