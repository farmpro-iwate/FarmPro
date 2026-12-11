/**
 * Issue #947 — explicit cloud READ-ONLY audit adapter. NOT wired to UI.
 *
 * Uses only GET /record-sync for cattle/calves and narrows the returned
 * records to allowlisted identity fields in memory. Never performs a PUT,
 * POST, DELETE, backup restore, local save or cloud reconciliation.
 *
 * Cloud endpoints are read sequentially and have no shared revision token,
 * so the two responses are NOT an atomic snapshot. Do not use these results
 * to determine final herd counts or authorize migration automatically.
 */
import {
  assertAnimalSyncContext, getAnimalSyncContext, withAnimalSyncRequest,
} from './animalRecordSyncSafety';
import { prepareAnimalIdentitySnapshot, type SnapshotPreparation } from './animalSnapshotPreparation';

type CloudRow = Readonly<Record<string, unknown>> & { id: string | number };

async function readRecords(endpoint: string, token: string): Promise<CloudRow[]> {
  const data = await withAnimalSyncRequest(async (signal) => {
    const response = await fetch(endpoint, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store',
      signal,
    });
    if (!response.ok) throw new Error('クラウドの読み取りに失敗しました。');
    return response.json() as Promise<unknown>;
  });
  if (!Array.isArray(data) || data.some(row =>
    row === null || typeof row !== 'object' ||
    (typeof row.id !== 'string' && typeof row.id !== 'number'))) {
    throw new Error('クラウドの記録形式を確認できません。');
  }
  return data as CloudRow[];
}

export async function readCloudAnimalIdentitySnapshot(): Promise<SnapshotPreparation> {
  const context = getAnimalSyncContext();
  if (!context.cloudEnabled || !context.token || !context.farmId || !context.userId) {
    throw new Error('クラウド同期の利用権限とログイン状態を確認できません。');
  }
  assertAnimalSyncContext(context);
  const calves = await readRecords('/api/calves/record-sync', context.token);
  assertAnimalSyncContext(context);
  const cattle = await readRecords('/api/cattle/record-sync', context.token);
  assertAnimalSyncContext(context);
  return prepareAnimalIdentitySnapshot(context.farmId, 'cloud', calves, cattle);
}
