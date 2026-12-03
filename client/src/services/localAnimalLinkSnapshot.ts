import { getFarmProDatabaseNameForAudit } from '../storage/db';
import type { CalvingRecord } from './calvingsApi';

/**
 * Snapshot for comparing two offline devices. No network, cloud pull, save,
 * automatic reconciliation, or local write is performed by this module.
 * The caller must decide whether and how to export the diagnostic data.
 */
export type LocalCalfLink = {
  id: number;
  calfNumber: string;
  identificationNumber: string;
  calvingId: string;
  syncRecordId: string;
  animalUid: string;
  cloudSyncPending: boolean;
  milkEndDate: string;
  managementStatus: string;
  cloudUpdatedAt: string;
  updatedAt: string;
};
export type LocalCalvingLink = {
  id: string;
  calfId: string;
  registeredToCalfLedger: boolean;
  actualCalvingDate: string;
  cowId: string;
};
export type LocalAnimalLinkSnapshot = {
  calves: LocalCalfLink[];
  calvings: LocalCalvingLink[];
};

type LocalCalfRow = {
  id: number;
  calfNumber?: string;
  identificationNumber?: string;
  calvingId?: string;
  syncRecordId?: string;
  animalUid?: string;
  cloudSyncPending?: boolean;
  milkEndDate?: string;
  managementStatus?: string;
  cloudUpdatedAt?: string;
  updatedAt?: string;
};

const str = (value: unknown) => String(value ?? '').trim();

export function buildLocalAnimalLinkSnapshot(
  calves: ReadonlyArray<LocalCalfRow>,
  calvings: ReadonlyArray<CalvingRecord>,
): LocalAnimalLinkSnapshot {
  return {
    calves: calves.map(calf => ({
      id: calf.id,
      calfNumber: str(calf.calfNumber),
      identificationNumber: str(calf.identificationNumber),
      calvingId: str(calf.calvingId),
      syncRecordId: str(calf.syncRecordId),
      animalUid: str(calf.animalUid),
      cloudSyncPending: calf.cloudSyncPending === true,
      milkEndDate: str(calf.milkEndDate),
      managementStatus: str(calf.managementStatus),
      cloudUpdatedAt: str(calf.cloudUpdatedAt),
      updatedAt: str(calf.updatedAt),
    })).sort((a, b) => a.id - b.id),
    calvings: calvings.map(calving => ({
      id: str(calving.id),
      calfId: str(calving.calfId),
      registeredToCalfLedger: calving.registeredToCalfLedger === true,
      actualCalvingDate: str(calving.actualCalvingDate),
      cowId: str(calving.cowId),
    })).sort((a, b) => a.id.localeCompare(b.id)),
  };
}

/**
 * Open the existing IndexedDB only. Never run normal FarmPro initialization:
 * if the database does not exist, abort the browser's implicit creation upgrade.
 * Opening an older existing version without specifying a version does not upgrade it.
 */
async function openExistingDatabaseForAudit(): Promise<IDBDatabase> {
  if (!('indexedDB' in window)) throw new Error('この端末では診断用データベースを読み取れません。');
  return new Promise((resolve, reject) => {
    const request = window.indexedDB.open(getFarmProDatabaseNameForAudit());
    request.onupgradeneeded = () => {
      // Version 1 would be created by an unversioned open of a missing database.
      // Abort it rather than creating a blank store during diagnostics.
      request.transaction?.abort();
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error(
      '端末内データが見つからないか、診断用に読み取れません。新しいデータは作成していません。',
    ));
    request.onblocked = () => reject(new Error('別画面がデータベースを使用中です。'));
  });
}

export async function readLocalAnimalLinkSnapshot(): Promise<LocalAnimalLinkSnapshot> {
  const database = await openExistingDatabaseForAudit();
  try {
    // Both tables must be read in the SAME readonly transaction.
    if (!database.objectStoreNames.contains('calves') ||
        !database.objectStoreNames.contains('calvings')) {
      throw new Error('子牛台帳または分娩記録の保存領域が存在しません。');
    }
    const transaction = database.transaction(['calves', 'calvings'], 'readonly');
    return await new Promise((resolve, reject) => {
      const calfRequest = transaction.objectStore('calves').getAll();
      const calvingRequest = transaction.objectStore('calvings').getAll();
      transaction.oncomplete = () => resolve(buildLocalAnimalLinkSnapshot(
        calfRequest.result as LocalCalfRow[],
        calvingRequest.result as (CalvingRecord & { id: string })[],
      ));
      transaction.onabort = transaction.onerror = () =>
        reject(transaction.error ?? new Error('端末内の個体照合データを読み取れませんでした。'));
    });
  } finally {
    database.close();
  }
}

/** Only an identical explicit sync key is strong enough for cross-device matching. */
export function compareLocalAnimalLinkSnapshots(
  pc: LocalAnimalLinkSnapshot,
  phone: LocalAnimalLinkSnapshot,
): { sameSyncKey: string[]; contentDifferences: string[]; identityUnverified: number } {
  const pcByKey = new Map<string, LocalCalfLink[]>();
  const phoneByKey = new Map<string, LocalCalfLink[]>();
  // A calvingId may be duplicated across device-local records. It is only
  // reconciliation evidence, never an authoritative cross-device sync key.
  // Legacy-generated sync IDs can be derived from a shared calving ID or
  // from device-local numeric IDs. Neither proves cross-device identity.
  const keyOf = (calf: LocalCalfLink) => {
    const key = calf.syncRecordId;
    return key.startsWith('calving:') || key.startsWith('local-calf:') ? '' : key;
  };
  for (const calf of pc.calves) {
    const key = keyOf(calf);
    if (key) pcByKey.set(key, [...(pcByKey.get(key) ?? []), calf]);
  }
  for (const calf of phone.calves) {
    const key = keyOf(calf);
    if (key) phoneByKey.set(key, [...(phoneByKey.get(key) ?? []), calf]);
  }
  const sameSyncKey: string[] = [];
  const contentDifferences: string[] = [];
  for (const [key, pcMatches] of pcByKey) {
    const phoneMatches = phoneByKey.get(key);
    if (!phoneMatches || pcMatches.length !== 1 || phoneMatches.length !== 1) continue;
    sameSyncKey.push(key);
    const p = pcMatches[0], q = phoneMatches[0];
    if (p.calfNumber !== q.calfNumber ||
        p.identificationNumber !== q.identificationNumber ||
        p.calvingId !== q.calvingId ||
        p.cloudSyncPending !== q.cloudSyncPending ||
        p.milkEndDate !== q.milkEndDate ||
        p.managementStatus !== q.managementStatus) contentDifferences.push(key);
  }
  return {
    sameSyncKey: sameSyncKey.sort(),
    contentDifferences: contentDifferences.sort(),
    identityUnverified: pc.calves.filter(c => !keyOf(c)).length +
      phone.calves.filter(c => !keyOf(c)).length,
  };
}

/** Read-only review of local calf/calving links, never an automatic merge. */
export function auditLocalCalfCalvingLinks(snapshot: LocalAnimalLinkSnapshot): {
  duplicateCalvingIds: string[];
  missingCalvingIds: string[];
  mismatchedCalfIds: string[];
} {
  const calfGroups = new Map<string, LocalCalfLink[]>();
  const calvingById = new Map(snapshot.calvings.map(c => [c.id, c]));
  const missing = new Set<string>();
  const mismatched = new Set<string>();
  for (const calf of snapshot.calves) {
    if (!calf.calvingId) continue;
    calfGroups.set(calf.calvingId, [...(calfGroups.get(calf.calvingId) ?? []), calf]);
    const calving = calvingById.get(calf.calvingId);
    if (!calving) {
      missing.add(calf.calvingId);
    } else if (calving.calfId && calving.calfId !== String(calf.id)) {
      mismatched.add(calf.calvingId);
    }
  }
  return {
    duplicateCalvingIds: [...calfGroups].filter(([, rows]) => rows.length > 1).map(([id]) => id).sort(),
    missingCalvingIds: [...missing].sort(),
    mismatchedCalfIds: [...mismatched].sort(),
  };
}

/**
 * A shared sync key is not proof of the same animal if formal identification
 * contradicts it. Report these conflicts separately from simple field drift.
 * No records are linked, changed or deleted.
 */
export function auditCrossDeviceCalfIdentityConflicts(
  pc: LocalAnimalLinkSnapshot,
  phone: LocalAnimalLinkSnapshot,
): { conflictingSyncKeys: string[]; ambiguousSyncKeys: string[] } {
  const groups = (rows: readonly LocalCalfLink[]) => {
    const byKey = new Map<string, LocalCalfLink[]>();
    for (const row of rows) {
      const key = row.syncRecordId;
      if (!key || key.startsWith('calving:') || key.startsWith('local-calf:')) continue;
      byKey.set(key, [...(byKey.get(key) ?? []), row]);
    }
    return byKey;
  };
  const pcGroups = groups(pc.calves), phoneGroups = groups(phone.calves);
  const conflicting = new Set<string>(), ambiguous = new Set<string>();
  for (const [key, first] of pcGroups) {
    const second = phoneGroups.get(key);
    if (!second) continue;
    if (first.length !== 1 || second.length !== 1) {
      ambiguous.add(key);
      continue;
    }
    const a = first[0], b = second[0];
    if ((a.identificationNumber && b.identificationNumber &&
         a.identificationNumber !== b.identificationNumber) ||
        (a.calvingId && b.calvingId && a.calvingId !== b.calvingId)) {
      conflicting.add(key);
    }
  }
  return {
    conflictingSyncKeys: [...conflicting].sort(),
    ambiguousSyncKeys: [...ambiguous].sort(),
  };
}
