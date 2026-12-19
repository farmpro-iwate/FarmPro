import { getAuthToken, readStoredAuthUserRaw } from './authClient';
import { resolveFarmDatabaseName } from '../storage/db';
import { withAnimalSyncRequest } from './animalRecordSyncSafety';
import { validateHistoricalCloudInspection, type HistoricalCloudInspection } from './animalUidHistoricalAudit';
import type { MigrationRow, MigrationSnapshot } from './animalUidMigrationPlan';

const fields = ['animalUid', 'identificationNumber', 'syncRecordId', 'syncId', 'calfNumber', 'earTag',
  'birthday', 'birthDate', 'calvingId', 'sourceCalfId', 'promotedCattleId', 'deletedAt', 'cloudSyncPending'] as const;

function project(rows: unknown, cloud: boolean): MigrationRow[] {
  if (!Array.isArray(rows)) throw new Error('台帳の全件記録を確認できません。');
  return rows.map(row => {
    if (!row || typeof row !== 'object' ||
        !(typeof row.id === 'string' && row.id.trim() || !cloud && typeof row.id === 'number' && Number.isSafeInteger(row.id))) {
      throw new Error('台帳の記録IDが不正です。');
    }
    const projected = Object.fromEntries(fields.filter(key => row[key] !== undefined &&
      (!cloud || !['sourceCalfId','promotedCattleId','cloudSyncPending'].includes(key))).map(key => {
      const value = row[key];
      return [key, value === null || ['string','number','boolean'].includes(typeof value) ? value : null];
    }));
    return { id: row.id, ...projected,
      // Only presence matters for review; never export queue contents or credentials.
      ...(!cloud && row.animalSyncOrigin !== undefined ? { animalSyncOrigin: true } : {}),
      ...(!cloud && row.animalSyncAttempt !== undefined ? { animalSyncAttempt: true } : {}) };
  });
}

function context(expectedFarmId: string) {
  const user = readStoredAuthUserRaw();
  const token = getAuthToken();
  if (!expectedFarmId || !user || user.active !== true || user.role !== 'owner' ||
      user.farmId !== expectedFarmId || !user.id || !token) {
    throw new Error('ログイン中の農場管理者を確認できません。');
  }
  return { farmId: user.farmId, userId: user.id, token, plan: user.plan,
    databaseName: resolveFarmDatabaseName(user.farmId) };
}
type Context = ReturnType<typeof context>;
function assertContext(before: Context) {
  const now = context(before.farmId);
  if (now.userId !== before.userId || now.token !== before.token || now.plan !== before.plan ||
      now.databaseName !== before.databaseName) throw new Error('ログインまたは農場情報が変わりました。照合用の取得を中止しました。');
}

/** Open ONLY an existing DB, with no version change or schema creation.
 * If it does not exist, abort IndexedDB's creation transaction.
 */
function openExisting(name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = window.indexedDB.open(name);
    let stopped = false;
    let absent = false;
    const timer = setTimeout(() => { stopped = true; reject(new Error('端末の台帳を開けませんでした。')); }, 10000);
    request.onupgradeneeded = () => {
      absent = true;
      request.transaction?.abort();
    };
    request.onerror = () => {
      clearTimeout(timer);
      reject(new Error(absent ? '端末の台帳が未作成です。空の台帳とは区別して照合を保留しました。' : '端末の台帳を読み取れません。'));
    };
    request.onblocked = () => {
      clearTimeout(timer); stopped = true; reject(new Error('端末の台帳が使用中です。照合を保留しました。'));
    };
    request.onsuccess = () => {
      clearTimeout(timer);
      if (stopped || absent) { request.result.close(); return; }
      resolve(request.result);
    };
  });
}

/** No normal repository or app DB opener: those may initialize stores or pull data. */
export async function captureDeviceAnimalMigrationSnapshot(source: 'pc' | 'phone', expectedFarmId: string): Promise<MigrationSnapshot> {
  if (source !== 'pc' && source !== 'phone') throw new Error('端末区分が不正です。');
  const before = context(expectedFarmId);
  const db = await openExisting(before.databaseName);
  try {
    assertContext(before);
    if (!db.objectStoreNames.contains('calves') || !db.objectStoreNames.contains('cattle')) {
      throw new Error('端末の台帳が揃っていません。照合を保留しました。');
    }
    const rows = await new Promise<{ calves: unknown; cattle: unknown }>((resolve, reject) => {
      const tx = db.transaction(['calves','cattle'], 'readonly');
      const calves = tx.objectStore('calves').getAll();
      const cattle = tx.objectStore('cattle').getAll();
      tx.oncomplete = () => resolve({ calves: calves.result, cattle: cattle.result });
      tx.onabort = () => reject(new Error('端末の台帳を読み取れません。'));
      tx.onerror = () => reject(new Error('端末の台帳を読み取れません。'));
    });
    assertContext(before);
    return { source, farmId: before.farmId, capturedAt: new Date().toISOString(), complete: true,
      calves: project(rows.calves, false), cattle: project(rows.cattle, false) };
  } finally { db.close(); }
}

export async function captureCloudAnimalMigrationSnapshot(expectedFarmId: string): Promise<MigrationSnapshot> {
  const before = context(expectedFarmId);
  if (!['standard','pro'].includes(before.plan)) throw new Error('クラウド同期契約を確認できません。');
  return withAnimalSyncRequest(async signal => {
    const response = await fetch('/api/animal-uid-migration/snapshot', {
      headers: { Authorization: `Bearer ${before.token}` }, cache: 'no-store', signal,
    });
    if (!response.ok) {
      throw new Error(response.status === 409 ? 'クラウドの台帳が未作成です。照合を保留しました。' : 'クラウドの台帳を安全に読み取れません。');
    }
    const value = await response.json();
    assertContext(before);
    if (value?.source !== 'cloud' || value.farmId !== before.farmId || value.complete !== true ||
        value.scope !== 'raw-record-sync-ledgers' || !Number.isFinite(Date.parse(value.capturedAt))) {
      throw new Error('クラウドの農場または台帳情報が一致しません。');
    }
    return { source: 'cloud', farmId: before.farmId, capturedAt: value.capturedAt, complete: true,
      calves: project(value.calves, true), cattle: project(value.cattle, true) };
  });
}

/** Existing legacy ledgers and both snapshot filenames, without invoking migration-capable readers. */
export async function captureHistoricalCloudAnimalInspection(expectedFarmId: string): Promise<HistoricalCloudInspection> {
  const before = context(expectedFarmId);
  if (!['standard','pro'].includes(before.plan)) throw new Error('クラウド同期契約を確認できません。');
  return withAnimalSyncRequest(async signal => {
    const response = await fetch('/api/animal-uid-migration/history', {
      headers: { Authorization: `Bearer ${before.token}` }, cache: 'no-store', signal,
    });
    if (!response.ok) throw new Error('過去のクラウド記録を安全に読み取れません。');
    const value: unknown = await response.json();
    assertContext(before);
    validateHistoricalCloudInspection(value, before.farmId);
    return { farmId: value.farmId, capturedAt: value.capturedAt, scope: value.scope,
      unscopedDemoSourcesUnverified: value.unscopedDemoSourcesUnverified, sources: value.sources.map(s => ({
      source: s.source, ledger: s.ledger, status: s.status,
      ...(s.exportedAt ? { exportedAt: s.exportedAt } : {}),
      ...(s.status === 'present' ? { rows: project(s.rows, s.source === 'current') } : {}),
    })) };
  });
}
