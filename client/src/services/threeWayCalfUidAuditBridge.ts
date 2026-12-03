import { parseLocalAnimalAudit } from './localAnimalLinkCompare';
import { auditFromFarmProBackup } from './backupAnimalAudit';
import { auditThreeWayCalfUids, type CloudCalfUidAuditRow,
  type ThreeWayCalfUidAuditResult } from './threeWayCalfUidAudit';

/**
 * Pure offline entrypoint for operator-approved three-way identity review.
 * The cloud JSON must be an authenticated, farm-scoped identity-only audit
 * export. Nothing is fetched, sent, merged or changed by this module.
 */
type CloudAuditEnvelope = {
  version: 1;
  farmId: string;
  capturedAt: string;
  source?: 'isolated-offline-copy';
  farmIdVerifiedAgainstLiveAccount?: false;
  atomicSnapshot: false;
  counts: { calves: number; cattle: number };
  calves: CloudCalfUidAuditRow[];
  cattle: unknown[];
};
const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown): v is string => typeof v === 'string';

export function parseCloudCalfIdentityAudit(json: string): CloudAuditEnvelope {
  if (json.length > 3_000_000) throw new Error('クラウドの診断ファイルが大きすぎます。');
  let raw: unknown;
  try { raw = JSON.parse(json); }
  catch { throw new Error('クラウドの診断ファイルを読み取れません。'); }
  if (!object(raw) || raw.version !== 1 || raw.atomicSnapshot !== false ||
    !text(raw.farmId) || !raw.farmId.trim() || raw.farmId === 'local-farm' ||
    !text(raw.capturedAt) || !Number.isFinite(Date.parse(raw.capturedAt)) ||
    !object(raw.counts) || !Number.isSafeInteger(raw.counts.calves) ||
    !Number.isSafeInteger(raw.counts.cattle) ||
    !Array.isArray(raw.calves) || !Array.isArray(raw.cattle) ||
    raw.calves.length !== raw.counts.calves ||
    raw.cattle.length !== raw.counts.cattle ||
    raw.calves.length > 10_000 || raw.cattle.length > 10_000 ||
    !raw.calves.every(row => object(row) && text(row.id) &&
      (row.animalUid === undefined || text(row.animalUid)) &&
      (row.calfNumber === undefined || text(row.calfNumber)) &&
      (row.identificationNumber === undefined || text(row.identificationNumber)) &&
      (row.calvingId === undefined || text(row.calvingId)) &&
      (row.milkEndDate === undefined || text(row.milkEndDate)) &&
      (row.managementStatus === undefined || text(row.managementStatus)) &&
      (row.deletedAt === undefined || text(row.deletedAt)))) {
    throw new Error('クラウドの個体ID診断ファイルの形式または頭数が一致しません。');
  }
  // Keep only allowlisted identity fields; never load medical or sales data.
  return {
    version: 1, farmId: raw.farmId as string, capturedAt: raw.capturedAt as string,
    ...(raw.source === 'isolated-offline-copy' ? {
      source: 'isolated-offline-copy' as const,
      farmIdVerifiedAgainstLiveAccount: false as const,
    } : {}),
    atomicSnapshot: false,
    counts: { calves: raw.counts.calves as number, cattle: raw.counts.cattle as number },
    calves: raw.calves.map(row => ({
      id: row.id,
      ...(text(row.animalUid) ? { animalUid: row.animalUid } : {}),
      ...(text(row.calfNumber) ? { calfNumber: row.calfNumber } : {}),
      ...(text(row.identificationNumber) ? { identificationNumber: row.identificationNumber } : {}),
      ...(text(row.calvingId) ? { calvingId: row.calvingId } : {}),
      // Keep an empty milkEndDate: empty means the calf is not recorded
      // as milk-ended, and omitting it loses this vital state.
      ...(text(row.milkEndDate) ? { milkEndDate: row.milkEndDate } : {}),
      ...(text(row.managementStatus) ? { managementStatus: row.managementStatus } : {}),
      ...(text(row.deletedAt) ? { deletedAt: row.deletedAt } : {}),
    })),
    // Preserve the source row count when re-exported so the JSON remains
    // parseable. Drop everything except identity-only cattle fields.
    cattle: raw.cattle.map(row => object(row) ? {
      ...(text(row.id) ? { id: row.id } : {}),
      ...(text(row.animalUid) ? { animalUid: row.animalUid } : {}),
      ...(text(row.identificationNumber) ? { identificationNumber: row.identificationNumber } : {}),
      ...(text(row.earTag) ? { earTag: row.earTag } : {}),
      ...(text(row.birthday) ? { birthday: row.birthday } : {}),
      ...(text(row.deletedAt) ? { deletedAt: row.deletedAt } : {}),
    } : {}),
  };
}

/** The local-export format predates farm scoping. A farm-bound read-only
 * comparison must use two existing backup exports carrying the same farm ID. */
export function compareThreeFarmBoundAnimalBackups(
  pcBackupJson: string, phoneBackupJson: string, cloudJson: string,
): ThreeWayCalfUidAuditResult {
  const pc = auditFromFarmProBackup(pcBackupJson);
  const phone = auditFromFarmProBackup(phoneBackupJson);
  const cloud = parseCloudCalfIdentityAudit(cloudJson);
  if (!pc.farmId || pc.farmId === 'local-farm' ||
      pc.farmId !== phone.farmId || pc.farmId !== cloud.farmId)
    throw new Error('PC・スマホ・クラウドの農場IDが一致しません。照合を中止しました。');
  // An offline copy names the farm via the operator and cannot prove it was
  // copied from the live authenticated farm. Return findings, but never a
  // confirmed match until independent source provenance is established.
  const result = auditThreeWayCalfUids(pc.snapshot, phone.snapshot, cloud.calves);
  if (cloud.source !== 'isolated-offline-copy') return result;
  return {
    ...result, confirmed: [],
    needsReview: [
      ...result.needsReview,
      ...result.confirmed.map(animalUid => ({
        animalUid, reason: 'unverified-farm-scope' as const,
        locations: ['pc', 'phone', 'cloud'] as ('pc' | 'phone' | 'cloud')[],
      })),
    ].sort((a, b) => a.animalUid.localeCompare(b.animalUid)),
  };
}

export function compareThreeAnimalAuditExports(
  pcJson: string,
  phoneJson: string,
  cloudJson: string,
): ThreeWayCalfUidAuditResult {
  const pc = parseLocalAnimalAudit(pcJson);
  const phone = parseLocalAnimalAudit(phoneJson);
  const cloud = parseCloudCalfIdentityAudit(cloudJson);
  // Legacy device audit exports contain no farmId. Without a trustworthy
  // common farm scope, reporting a confirmed identity is unsafe.
  const result = auditThreeWayCalfUids(pc, phone, cloud.calves);
  return {
    ...result,
    confirmed: [],
    needsReview: [
      ...result.needsReview,
      ...result.confirmed.map(animalUid => ({
        animalUid, reason: 'unverified-farm-scope' as const,
        locations: ['pc', 'phone', 'cloud'] as ('pc' | 'phone' | 'cloud')[],
      })),
    ].sort((a, b) => a.animalUid.localeCompare(b.animalUid)),
  };
}
