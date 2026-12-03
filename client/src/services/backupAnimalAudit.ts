import { buildLocalAnimalLinkSnapshot, type LocalAnimalLinkSnapshot } from './localAnimalLinkSnapshot';
import { compareDeviceAuditFiles, type DeviceAuditComparison } from './localAnimalLinkCompare';
import { createCalfRecordReviewPlan, type CalfRecordReviewPlan } from './calfRecordReviewPlan';

/**
 * Offline projection from an EXISTING FarmPro backup. This NEVER restores
 * data, opens IndexedDB, calls APIs, or exposes non-identity store contents.
 * The full backup stays in browser memory and is not sent to GitHub/cloud.
 */
export type OfflineBackupAnimalAudit = {
  snapshot: LocalAnimalLinkSnapshot;
  farmId: string;
  exportedAt: string;
  appVersion: string;
};
const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const string = (v: unknown) => typeof v === 'string' ? v : '';

export function auditFromFarmProBackup(json: string): OfflineBackupAnimalAudit {
  if (json.length > 50_000_000) throw new Error('バックアップファイルが大きすぎます。');
  let data: unknown;
  try { data = JSON.parse(json); }
  catch { throw new Error('バックアップJSONを読み取れません。'); }
  if (!object(data) || data.format !== 'farmpro-backup' ||
      !Number.isSafeInteger(data.schemaVersion) || !object(data.stores) ||
      !Array.isArray(data.stores.calves) || !Array.isArray(data.stores.calvings) ||
      !data.stores.calves.every((row: unknown) => object(row) && Number.isSafeInteger(row.id)) ||
      !data.stores.calvings.every((row: unknown) => object(row) && typeof row.id === 'string') ||
      data.stores.calves.length > 10_000 || data.stores.calvings.length > 10_000 ||
      typeof data.exportedAt !== 'string' || typeof data.appVersion !== 'string') {
    throw new Error('FarmProバックアップの子牛・分娩データを安全に確認できません。');
  }
  const calves = data.stores.calves.map((row: Record<string, unknown>) => ({
    id: row.id as number,
    calfNumber: string(row.calfNumber),
    identificationNumber: string(row.identificationNumber),
    calvingId: string(row.calvingId),
    syncRecordId: string(row.syncRecordId),
    animalUid: string(row.animalUid),
    cloudSyncPending: row.cloudSyncPending === true,
    milkEndDate: string(row.milkEndDate),
    managementStatus: string(row.managementStatus),
    cloudUpdatedAt: string(row.cloudUpdatedAt),
    updatedAt: string(row.updatedAt),
  }));
  const calvings = data.stores.calvings.map((row: Record<string, unknown>) => ({
    id: row.id as string,
    calfId: string(row.calfId),
    registeredToCalfLedger: row.registeredToCalfLedger === true,
    actualCalvingDate: string(row.actualCalvingDate),
    cowId: string(row.cowId),
  }));
  return {
    snapshot: buildLocalAnimalLinkSnapshot(calves, calvings),
    farmId: object(data.farm) ? string(data.farm.id).trim() : '',
    exportedAt: data.exportedAt,
    appVersion: data.appVersion,
  };
}

/** Both backups must declare the same authenticated farm, never a generic local farm. */
export function compareTwoFarmProBackups(
  pcJson: string,
  phoneJson: string,
): {
  comparison: DeviceAuditComparison;
  pcExportedAt: string;
  phoneExportedAt: string;
  pcCalves: LocalAnimalLinkSnapshot['calves'];
  phoneCalves: LocalAnimalLinkSnapshot['calves'];
  reviewPlan: CalfRecordReviewPlan;
} {
  const pc = auditFromFarmProBackup(pcJson);
  const phone = auditFromFarmProBackup(phoneJson);
  if (!pc.farmId || pc.farmId === 'local-farm' ||
      pc.farmId !== phone.farmId)
    throw new Error('PCとスマホの農場IDが一致しないため、比較を中止しました。');
  return {
    comparison: compareDeviceAuditFiles(pc.snapshot, phone.snapshot),
    reviewPlan: createCalfRecordReviewPlan(pc.snapshot, phone.snapshot),
    pcCalves: pc.snapshot.calves,
    phoneCalves: phone.snapshot.calves,
    pcExportedAt: pc.exportedAt,
    phoneExportedAt: phone.exportedAt,
  };
}
