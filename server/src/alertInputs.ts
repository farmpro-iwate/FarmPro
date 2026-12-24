import path from 'node:path';
import { currentFarmId } from './farmContext';
import { dataPath } from './jsonStore';
import { safeId, strictRead, withdrawalCompletions } from './accountLifecycle';
import { normalizeSettings } from './alertSettingsStore';

type Row = Record<string, any> & { id: string | number };
type SaleRow = Record<string, any> & { id: string };
const object = (x: unknown): x is Record<string, any> => Boolean(x && typeof x === 'object' && !Array.isArray(x));

async function readFarmFile(file: string): Promise<unknown> {
  // No generic legacy fallback, no default-account files, and no writes.
  // All specified filenames are application constants.
  return strictRead(path.dirname(dataPath(file)), file, true);
}
function liveRows(value: unknown): Row[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error('ALERT_RECORD_STORE_INVALID');
  const ids = new Set<string>();
  const rows: Row[] = [];
  for (const row of value) {
    if (!object(row) || !(typeof row.id === 'string' || typeof row.id === 'number') ||
        !String(row.id).trim() || ids.has(String(row.id))) throw new Error('ALERT_RECORD_ID_INVALID');
    ids.add(String(row.id));
    if (!row.deletedAt) rows.push(row as Row);
  }
  return rows;
}
async function liveSynced(sync: string, legacy?: string, useSyncId = false): Promise<Row[]> {
  const canonical = await readFarmFile(sync);
  // An existing canonical file is authoritative, even when all records
  // are tombstones or the array is empty. Never revive old records.
  if (canonical === undefined && legacy) return liveRows(await readFarmFile(legacy));
  const rows = liveRows(canonical);
  // The browser stores the cloud key as syncRecordId; the server stores it
  // as id. Carry that same identity into treatment-course recovery matching.
  return useSyncId ? rows.map(row => ({ ...row, syncRecordId: String(row.id) })) : rows;
}

export async function readFarmAlertInputs() {
  const farm = currentFarmId();
  if (!safeId(farm)) throw new Error('ALERT_FARM_REQUIRED');
  if ((await withdrawalCompletions()).some(row => row.farmId === farm)) throw new Error('FARM_WITHDRAWN');
  const [schedules, breedings, vaccines, treatments, sales, alertSettings, farmSettings, calvings] = await Promise.all([
    liveSynced('schedules-sync.json', 'schedules.json'),
    liveSynced('breedings.json'),
    liveSynced('vaccines-sync.json', 'vaccines.json'),
    liveSynced('treatments-sync.json', 'treatments.json', true),
    liveSynced('sales-sync.json'),
    readFarmFile('alert-settings.json'), readFarmFile('farm-settings.json'), liveSynced('calvings.json'),
  ]);
  if ((alertSettings !== undefined && !object(alertSettings)) || (farmSettings !== undefined && !object(farmSettings))) {
    throw new Error('ALERT_SETTINGS_STORE_INVALID');
  }
  const settings = normalizeSettings(object(alertSettings) ? alertSettings : {});
  const cycleDays = object(farmSettings) && farmSettings.estrousCycleDays !== undefined
    ? Number(farmSettings.estrousCycleDays) : 21;
  // Keep the same numeric-cycle validation as the shared projection.
  return { schedules, breedings, vaccines, treatments, calvings, sales: sales.map((row): SaleRow => ({ ...row, id: String(row.id) })), settings, cycleDays };
}
