import { getFarmProDatabaseNameForAudit } from '../storage/db';
import { planCalfUidRelationships, type CalfUidLinkCandidate,
  type CalvingUidLinkCandidate, type SaleUidLinkCandidate } from './calfUidRelationshipPlan';

type CalfRow = CalfUidLinkCandidate & { [key: string]: unknown };
type CalvingRow = CalvingUidLinkCandidate & { [key: string]: unknown };
type SaleRow = SaleUidLinkCandidate & { [key: string]: unknown };
export type UidMigrationSnapshot = { calves: CalfRow[]; calvings: CalvingRow[]; sales: SaleRow[] };
export type UidMigrationApproval = {
  /** The caller must explicitly confirm the EXACT already-reviewed snapshot. */
  confirmed: true;
  expectedSnapshot: UidMigrationSnapshot;
  /** Identifiers explicitly approved by the operator; empty arrays are valid. */
  calfIds: number[];
  calvingIds: string[];
  saleIds: string[];
};

/**
 * Not connected to any UI or startup path. This is a guarded, opt-in commit
 * building block. No legacy identity is generated or auto-reconciled.
 * The IndexedDB read/validate/write occurs in ONE atomic transaction.
 * No cloud request and no automatic sync are made.
 */
export async function commitReviewedCalfUids(approval: UidMigrationApproval): Promise<{
  calves: number; calvings: number; sales: number;
}> {
  if (approval?.confirmed !== true || !approval.expectedSnapshot ||
      !Array.isArray(approval.calfIds) || !Array.isArray(approval.calvingIds) ||
      !Array.isArray(approval.saleIds)) throw new Error('個体UID移行は明示的な確認が必要です。');
  const unique = <T>(values: T[]) => new Set(values).size === values.length;
  if (!unique(approval.calfIds) || !unique(approval.calvingIds) || !unique(approval.saleIds))
    throw new Error('移行対象IDが重複しています。');
  const dbName = getFarmProDatabaseNameForAudit();
  if (!('indexedDB' in window)) throw new Error('端末内DBを確認できません。');
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = window.indexedDB.open(dbName);
    req.onupgradeneeded = () => req.transaction?.abort(); // Never create a new DB.
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(new Error('既存の農場DBを開けません。'));
    req.onblocked = () => reject(new Error('端末内DBが使用中です。'));
  });
  try {
    if (getFarmProDatabaseNameForAudit() !== dbName)
      throw new Error('農場が切り替わったため移行を中止しました。');
    if (!['calves', 'calvings', 'sales'].every(name => db.objectStoreNames.contains(name)))
      throw new Error('必要な台帳が見つかりません。');
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(['calves', 'calvings', 'sales'], 'readwrite');
      const calfStore = tx.objectStore('calves');
      const calvingStore = tx.objectStore('calvings');
      const saleStore = tx.objectStore('sales');
      const requests = [calfStore.getAll(), calvingStore.getAll(), saleStore.getAll()];
      let queued = false;
      let result = { calves: 0, calvings: 0, sales: 0 };
      const fail = () => { try { tx.abort(); } catch { /* transaction already aborted */ } };
      const inspect = () => {
        if (queued || requests.some(req => req.readyState !== 'done')) return;
        queued = true;
        try {
          if (getFarmProDatabaseNameForAudit() !== dbName)
            throw new Error('農場が切り替わりました。');
          const current: UidMigrationSnapshot = {
            calves: requests[0].result as CalfRow[],
            calvings: requests[1].result as CalvingRow[],
            sales: requests[2].result as SaleRow[],
          };
          // Recheck the complete reviewed rows, including unrelated fields;
          // a concurrent edit or cloud pull must invalidate approval.
          if (JSON.stringify(current) !== JSON.stringify(approval.expectedSnapshot))
            throw new Error('確認後にデータが変更されたため移行を中止しました。');
          const plan = planCalfUidRelationships(current.calves, current.calvings, current.sales);
          const calfLinks = new Map(plan.calfUids.retain.map(x => [x.localId, x.animalUid]));
          const calvingLinks = new Map(plan.calvings.map(x => [x.id, x.animalUid]));
          const saleLinks = new Map(plan.sales.map(x => [x.id, x.animalUid]));
          if (approval.calfIds.some(id => !calfLinks.has(id)) ||
              approval.calvingIds.some(id => !calvingLinks.has(id)) ||
              approval.saleIds.some(id => !saleLinks.has(id)))
            throw new Error('個体の照合が確定していない記録は移行できません。');
          for (const row of current.calves) {
            if (!approval.calfIds.includes(row.id)) continue;
            calfStore.put({ ...row, animalUid: calfLinks.get(row.id) });
            result.calves++;
          }
          for (const row of current.calvings) {
            if (!approval.calvingIds.includes(row.id)) continue;
            calvingStore.put({ ...row, animalUid: calvingLinks.get(row.id) });
            result.calvings++;
          }
          for (const row of current.sales) {
            if (!approval.saleIds.includes(row.id)) continue;
            saleStore.put({ ...row, animalUid: saleLinks.get(row.id) });
            result.sales++;
          }
        } catch {
          fail();
        }
      };
      for (const req of requests) req.onsuccess = inspect;
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(new Error('個体UID移行を中止しました。データは変更していません。'));
      tx.onerror = () => reject(tx.error ?? new Error('移行に失敗しました。'));
    });
  } finally {
    db.close();
  }
}
