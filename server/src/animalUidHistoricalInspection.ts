import { safeId, strictRead } from './accountLifecycle';

const fields = ['animalUid', 'identificationNumber', 'syncRecordId', 'syncId', 'calfNumber', 'earTag',
  'birthday', 'birthDate', 'calvingId', 'deletedAt'] as const;
type Ledger = 'cattle' | 'calves';
type Source = 'current' | 'legacy-ledger' | 'scoped-snapshot' | 'legacy-snapshot';
type Status = 'present' | 'missing' | 'empty-placeholder' | 'unavailable' | 'farm-unverified';
type Entry = { source: Source; ledger: Ledger; status: Status; rows?: unknown[]; exportedAt?: string };

/** Identity-only projection of every raw row; never trust historical local numeric IDs as cloud IDs. */
export function projectAnimalInspectionRows(value: unknown, current: boolean) {
  if (!Array.isArray(value)) throw new Error('MIGRATION_LEDGER_INVALID');
  return value.map(row => {
    if (!row || typeof row !== 'object' ||
        !(typeof row.id === 'string' && row.id.trim() || !current && typeof row.id === 'number' && Number.isSafeInteger(row.id))) {
      throw new Error('MIGRATION_LEDGER_INVALID');
    }
    return Object.fromEntries([['id', row.id], ...fields.filter(key => row[key] !== undefined).map(key => {
      const value = row[key];
      return [key, value === null || ['string','number','boolean'].includes(typeof value) ? value : null];
    }), ...(!current && row.cloudSyncPending === true ? [['cloudSyncPending', true]] : []),
    ...(!current && row.animalSyncOrigin !== undefined ? [['animalSyncOrigin', true]] : []),
    ...(!current && row.animalSyncAttempt !== undefined ? [['animalSyncAttempt', true]] : [])]);
  });
}
function entry(source: Source, ledger: Ledger, status: Status, rows?: unknown[], exportedAt?: string): Entry {
  return { source, ledger, status, ...(rows !== undefined ? { rows } : {}), ...(exportedAt ? { exportedAt } : {}) };
}
async function ledgerFile(root: string, path: string, source: Source, ledger: Ledger): Promise<Entry> {
  try {
    const value = await strictRead(root, path, true);
    return value === undefined ? entry(source, ledger, 'missing') :
      entry(source, ledger, 'present', projectAnimalInspectionRows(value, source === 'current'));
  } catch { return entry(source, ledger, 'unavailable'); }
}
async function snapshotFile(root: string, path: string, source: 'scoped-snapshot' | 'legacy-snapshot', farmId: string): Promise<Entry[]> {
  const both = (status: Status) => (['cattle','calves'] as const).map(ledger => entry(source, ledger, status));
  try {
    const stored = await strictRead(root, path, true);
    if (stored === undefined) return both('missing');
    if (stored === null) return both('empty-placeholder');
    const snapshot = stored?.snapshot;
    // A legacy filename, even inside a farm directory, is not evidence of ownership.
    if (snapshot?.farm?.id !== farmId) return both('farm-unverified');
    if (snapshot.format !== 'farmpro-backup' || !Number.isInteger(snapshot.schemaVersion) ||
        snapshot.schemaVersion < 1 || typeof snapshot.appVersion !== 'string' || !snapshot.appVersion.trim() ||
        typeof snapshot.exportedAt !== 'string' || !Number.isFinite(Date.parse(snapshot.exportedAt)) ||
        !snapshot.stores || typeof snapshot.stores !== 'object' || Array.isArray(snapshot.stores)) return both('unavailable');
    return (['cattle','calves'] as const).map(ledger => {
      // Absent store is not an empty ledger. Preserve the other ledger if available.
      if (!Object.prototype.hasOwnProperty.call(snapshot.stores, ledger)) return entry(source, ledger, 'missing', undefined, snapshot.exportedAt);
      try { return entry(source, ledger, 'present', projectAnimalInspectionRows(snapshot.stores[ledger], false), snapshot.exportedAt); }
      catch { return entry(source, ledger, 'unavailable', undefined, snapshot.exportedAt); }
    });
  } catch { return both('unavailable'); }
}

/** Caller owns the authenticated farm request and lifecycle lock, validates the farm directory.
 * Do not use default or migration-capable JSON readers, nor unscoped demo seed files.
 */
export async function inspectHistoricalCloudAnimalSources(root: string, farmId: string) {
  if (!safeId(farmId)) throw new Error('INVALID_FARM_ID');
  const prefix = `farms/${farmId}/`;
  const sources = [
    await ledgerFile(root, prefix + 'cattle-record-sync.json', 'current', 'cattle'),
    await ledgerFile(root, prefix + 'calves-sync.json', 'current', 'calves'),
    await ledgerFile(root, prefix + 'cattle.json', 'legacy-ledger', 'cattle'),
    await ledgerFile(root, prefix + 'calves.json', 'legacy-ledger', 'calves'),
    ...await snapshotFile(root, prefix + `cloudSnapshot-${farmId}.json`, 'scoped-snapshot', farmId),
    ...await snapshotFile(root, prefix + 'cloudSnapshot.json', 'legacy-snapshot', farmId),
  ];
  return { farmId, capturedAt: new Date().toISOString(), scope: 'historical-cloud-animal-review-only',
    unscopedDemoSourcesUnverified: farmId === 'farm-demo', sources };
}
