/**
 * Issue #947 — opt-in, READ-ONLY local identity snapshot adapter.
 *
 * Not wired to the production UI. No server call, no export/download,
 * no database writes, and no logging of animal information.
 * A shared readonly IndexedDB transaction gives calves/cattle a consistent
 * local snapshot, and session context is checked before and after the read.
 */
import { getStoredAuthUser } from './authClient';
import { openFarmProDatabase } from '../storage/db';
import type { StoredRecord } from '../storage/types';
import { prepareAnimalIdentitySnapshot, type SnapshotPreparation } from './animalSnapshotPreparation';

export async function readLocalAnimalIdentitySnapshot(
  source: 'pc' | 'phone',
): Promise<SnapshotPreparation> {
  const initial = getStoredAuthUser();
  const farmId = String(initial?.farmId ?? '').trim();
  const userId = String(initial?.id ?? '').trim();
  if (!farmId || !userId || !initial?.active)
    throw new Error('農場とログイン状態を確認できません。');

  const db = await openFarmProDatabase();
  const current = getStoredAuthUser();
  if (current?.farmId !== farmId || current.id !== userId || !current.active)
    throw new Error('読み取り中に農場のログイン情報が変わりました。');

  const rows = await new Promise<{ calves: StoredRecord[]; cattle: StoredRecord[] }>((resolve, reject) => {
    let calves: StoredRecord[] = [];
    let cattle: StoredRecord[] = [];
    let settled = false;
    const rejectOnce = (error: Error) => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    try {
      const tx = db.transaction(['calves', 'cattle'], 'readonly');
      const calfRequest = tx.objectStore('calves').getAll() as IDBRequest<StoredRecord[]>;
      const cattleRequest = tx.objectStore('cattle').getAll() as IDBRequest<StoredRecord[]>;
      calfRequest.onsuccess = () => { calves = calfRequest.result; };
      cattleRequest.onsuccess = () => { cattle = cattleRequest.result; };
      tx.oncomplete = () => {
        if (!settled) {
          settled = true;
          resolve({ calves, cattle });
        }
      };
      tx.onerror = () => rejectOnce(tx.error ?? new Error('読み取りに失敗しました。'));
      tx.onabort = () => rejectOnce(tx.error ?? new Error('読み取りが中断されました。'));
    } catch {
      rejectOnce(new Error('読み取り専用トランザクションを開始できません。'));
    }
  });

  const after = getStoredAuthUser();
  if (after?.farmId !== farmId || after.id !== userId || !after.active)
    throw new Error('読み取り中に農場のログイン情報が変わりました。');
  return prepareAnimalIdentitySnapshot(farmId, source, rows.calves, rows.cattle);
}
