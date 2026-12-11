/**
 * One-time Issue #947 repair for the user-confirmed 2026-11-11 duplicate.
 *
 * There is intentionally no generic delete-by-ID API. The only removable row
 * is the historical unreferenced A original identified by its immutable
 * registration timestamp, with B and its explicit links protected.
 * Preview is read-only. Commit revalidates the same facts inside ONE write
 * transaction spanning all farm stores. No cloud operations are performed.
 */
import { getStoredAuthUser } from './authClient';
import { getCurrentFarmProPlanId } from '../plans/current-plan';
import { FARM_PRO_STORE_NAMES, openFarmProDatabase } from '../storage/db';
import type { StoreName, StoredRecord } from '../storage/types';
import { auditDuplicateCalfLinks, LINK_STORES, type LinkStoreName } from './duplicateCalfLinkAudit';

const TARGET_BIRTHDAY = '2026-11-11';
const A_CREATED = '2026-11-11T00:25:15.282Z';
const B_CREATED = '2026-11-19T03:49:05.716Z';
const asText = (value: unknown) =>
  typeof value === 'number' || typeof value === 'string' ? String(value).trim() : '';

type Row = StoredRecord & { [key: string]: unknown };
type AllRows = Record<StoreName, Row[]>;
export type DuplicateCleanupOutcome = {
  eligible: boolean;
  explanation: string;
  originalsBefore: number;
  originalsAfter?: number;
  didRemove: boolean;
};

function verifySingleDuplicate(originals: AllRows): { a: Row; b: Row } {
  const calves = originals.calves;
  if (calves.length !== 13)
    throw new Error('子牛の原本件数が確認時の13件と違います。変更しません。');
  const candidateA = calves.filter(c => c.birthday === TARGET_BIRTHDAY && c.createdAt === A_CREATED);
  const candidateB = calves.filter(c => c.birthday === TARGET_BIRTHDAY && c.createdAt === B_CREATED);
  if (candidateA.length !== 1 || candidateB.length !== 1 ||
      candidateA[0].id === candidateB[0].id)
    throw new Error('対象の子牛2記録を特定できません。変更しません。');
  const [a, b] = [candidateA[0], candidateB[0]];
  const calvingId = asText(a.calvingId);
  if (!calvingId || calvingId !== asText(b.calvingId) ||
      calves.filter(c => asText(c.calvingId) === calvingId).length !== 2)
    throw new Error('分娩記録と子牛2件の対応が一致しません。変更しません。');
  const matchingCalvings = originals.calvings.filter(c => asText(c.id) === calvingId);
  if (matchingCalvings.length !== 1 || asText(matchingCalvings[0].calfId) !== asText(b.id))
    throw new Error('分娩原本が候補Bを指していません。変更しません。');
  if (a.deletedAt || b.deletedAt) throw new Error('削除状態が変更されています。変更しません。');
  const evidence = auditDuplicateCalfLinks(
    [a, b], matchingCalvings,
    Object.fromEntries(LINK_STORES.map(store => [store, originals[store]])) as
      Partial<Record<LinkStoreName, Row[]>>, false,
  );
  if (evidence.groups.length !== 1 ||
      evidence.groups[0].unresolvedRecords !== 0 ||
      evidence.groups[0].candidates.find(c => c.registeredAt === A_CREATED)?.directLinkTotal !== 0 ||
      evidence.groups[0].candidates.find(c => c.registeredAt === B_CREATED)?.directLinkTotal !== 4 ||
      !['sales', 'treatments', 'activityRecords', 'expenses'].every(store =>
        evidence.groups[0].candidates.find(c => c.registeredAt === B_CREATED)
          ?.directLinkCounts[store as LinkStoreName] === 1))
    throw new Error('関連履歴の件数が前回の確認結果と異なります。変更しません。');

  // Conservatively reject references not counted by the diagnostic, including
  // nested named references. Exclude each record's own primary key ('id').
  const aId = asText(a.id);
  const aSyncId = asText(a.syncRecordId);
  const referenced = new Set([aId, aSyncId, asText(a.temporaryCalfNumber)].filter(Boolean));
  for (const store of FARM_PRO_STORE_NAMES) {
    for (const record of originals[store]) {
      if (store === 'calves' && record.id === a.id) continue;
      if (mentionsCalfReference(record, referenced)) {
        throw new Error(`${store} に候補Aを参照する可能性がある記録があります。変更しません。`);
      }
    }
  }
  return { a, b };
}

function mentionsCalfReference(value: unknown, candidateIds: ReadonlySet<string>, depth = 0): boolean {
  if (!value || typeof value !== 'object' || depth > 6) return false;
  if (Array.isArray(value))
    return value.some(v => mentionsCalfReference(v, candidateIds, depth + 1));
  const record = value as Record<string, unknown>;
  const type = asText(record.animalKind || record.animalType || record.targetType);
  return Object.entries(record).some(([key, item]) => {
    if (/^(calfId|targetCalfId|sourceCalfId|relatedCalfId|linkedCalfId|recipientCalfId)$/i.test(key))
      return candidateIds.has(asText(item));
    if (/^(animalId|targetId|subjectId)$/i.test(key) && ['calf', '子牛'].includes(type))
      return candidateIds.has(asText(item));
    return item && typeof item === 'object' ? mentionsCalfReference(item, candidateIds, depth + 1) : false;
  });
}

function assertOperator() {
  const user = getStoredAuthUser();
  const farmId = asText(user?.farmId);
  const userId = asText(user?.id);
  if (!user?.active || !farmId || !userId)
    throw new Error('ログイン農場を確認できません。');
  if (getCurrentFarmProPlanId() !== 'free')
    throw new Error('この整理処理は端末保存のFree版専用です。同期中の農場は操作できません。');
  if (window.localStorage.getItem(`farmpro.withdrawnFarm.${encodeURIComponent(farmId)}`))
    throw new Error('退会済みの農場は操作できません。');
  return { farmId, userId };
}

async function operate(remove: boolean): Promise<DuplicateCleanupOutcome> {
  const originalOwner = assertOperator();
  const db = await openFarmProDatabase();
  if (JSON.stringify(assertOperator()) !== JSON.stringify(originalOwner))
    throw new Error('農場が変わったため中止しました。');
  return new Promise((resolve, reject) => {
    const tx = db.transaction(FARM_PRO_STORE_NAMES, remove ? 'readwrite' : 'readonly');
    const requests = Object.fromEntries(FARM_PRO_STORE_NAMES.map(store => [
      store, tx.objectStore(store).getAll() as IDBRequest<Row[]>,
    ])) as Record<StoreName, IDBRequest<Row[]>>;
    let outcome: DuplicateCleanupOutcome | null = null;
    let failure: Error | null = null;
    const examine = () => {
      if (outcome || failure ||
          FARM_PRO_STORE_NAMES.some(name => requests[name].readyState !== 'done')) return;
      try {
        if (JSON.stringify(assertOperator()) !== JSON.stringify(originalOwner))
          throw new Error('農場が変わったため中止しました。');
        const rows = Object.fromEntries(FARM_PRO_STORE_NAMES.map(name =>
          [name, requests[name].result])) as AllRows;
        const { a } = verifySingleDuplicate(rows);
        outcome = {
          eligible: true,
          explanation: remove ? '候補Aだけを整理しました。候補Bと履歴は変更していません。' :
            '候補Aのみ整理できる条件を満たしています。',
          originalsBefore: rows.calves.length,
          ...(remove ? { originalsAfter: rows.calves.length - 1 } : {}),
          didRemove: remove,
        };
        if (remove) tx.objectStore('calves').delete(a.id);
      } catch (error) {
        failure = error instanceof Error ? error : new Error('対象記録を確認できません。');
        tx.abort();
      }
    };
    tx.oncomplete = () => {
      try {
        if (JSON.stringify(assertOperator()) !== JSON.stringify(originalOwner))
          throw new Error('農場が変わったため結果を確認できません。');
        if (!outcome) throw new Error('診断結果を確認できません。');
        resolve(outcome);
      } catch (error) { reject(error); }
    };
    tx.onabort = () => reject(failure ?? tx.error ?? new Error('整理を中止しました。記録は保持されています。'));
    tx.onerror = () => { failure ??= tx.error; };
    FARM_PRO_STORE_NAMES.forEach(name => { requests[name].onsuccess = examine; });
  });
}

export const previewOneTimeDuplicateCleanup = () => operate(false);

/** Must only be invoked after explicit operator confirmation in the repair UI. */
export const commitOneTimeDuplicateCleanup = () => operate(true);
