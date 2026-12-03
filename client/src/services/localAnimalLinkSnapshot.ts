import { openFarmProDatabase } from '../storage/db';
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
  cloudSyncPending: boolean;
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
  cloudSyncPending?: boolean;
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
      cloudSyncPending: calf.cloudSyncPending === true,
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

export async function readLocalAnimalLinkSnapshot(): Promise<LocalAnimalLinkSnapshot> {
  const database = await openFarmProDatabase();
  // Both tables must be read in the SAME readonly transaction. Separate reads
  // could straddle a legitimate concurrent save and invent an inconsistent link.
  const transaction = database.transaction(['calves', 'calvings'], 'readonly');
  return new Promise((resolve, reject) => {
    const calfRequest = transaction.objectStore('calves').getAll();
    const calvingRequest = transaction.objectStore('calvings').getAll();
    transaction.oncomplete = () => resolve(buildLocalAnimalLinkSnapshot(
      calfRequest.result as LocalCalfRow[],
      calvingRequest.result as (CalvingRecord & { id: string })[],
    ));
    transaction.onabort = transaction.onerror = () =>
      reject(transaction.error ?? new Error('端末内の個体照合データを読み取れませんでした。'));
  });
}

/** Only an identical explicit sync key is strong enough for cross-device matching. */
export function compareLocalAnimalLinkSnapshots(
  pc: LocalAnimalLinkSnapshot,
  phone: LocalAnimalLinkSnapshot,
): { sameSyncKey: string[]; contentDifferences: string[]; identityUnverified: number } {
  const pcByKey = new Map<string, LocalCalfLink[]>();
  const phoneByKey = new Map<string, LocalCalfLink[]>();
  const keyOf = (calf: LocalCalfLink) =>
    calf.syncRecordId || (calf.calvingId ? `calving:${calf.calvingId}` : '');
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
        p.cloudSyncPending !== q.cloudSyncPending) contentDifferences.push(key);
  }
  return {
    sameSyncKey: sameSyncKey.sort(),
    contentDifferences: contentDifferences.sort(),
    identityUnverified: pc.calves.filter(c => !keyOf(c)).length +
      phone.calves.filter(c => !keyOf(c)).length,
  };
}
