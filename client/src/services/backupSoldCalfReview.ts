import { auditSoldCalfHistoryMatches, type SoldHistoryFinding } from './soldCalfHistoryAudit';

/**
 * Review sales against calves ONLY within the same device backup.
 * Legacy calfId and calvingId are device-scoped hints, not proof of identity.
 * This module never exposes prices, settlements or customer data.
 */
export type BackupSoldCalfReview = {
  rawCounts: { calves: number; sales: number };
  findings: SoldHistoryFinding[];
  humanReviewRequired: true;
  mutationAllowed: false;
};

const obj = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const asText = (value: unknown) => typeof value === 'string' || typeof value === 'number'
  ? String(value) : '';
export function inspectSoldCalvesFromBackup(backupJson: string): BackupSoldCalfReview {
  if (backupJson.length > 50_000_000) throw new Error('バックアップが大きすぎます。');
  let raw: unknown;
  try { raw = JSON.parse(backupJson); }
  catch { throw new Error('バックアップJSONを読み取れません。'); }
  if (!obj(raw) || raw.format !== 'farmpro-backup' || !obj(raw.stores) ||
    !Array.isArray(raw.stores.calves) || !Array.isArray(raw.stores.sales) ||
    raw.stores.calves.length > 10_000 || raw.stores.sales.length > 20_000 ||
    !raw.stores.calves.every(obj) || !raw.stores.sales.every(obj))
    throw new Error('販売・子牛記録を安全に確認できません。');
  // Only identity and status fields enter the diagnostic. No prices or notes.
  const calves = raw.stores.calves.map((row: Record<string, unknown>) => ({
    id: asText(row.id),
    calfNumber: asText(row.calfNumber),
    calvingId: asText(row.calvingId),
    birthday: asText(row.birthday || row.birthDate),
    name: asText(row.name),
    managementStatus: asText(row.managementStatus),
  }));
  const sales = raw.stores.sales.map((row: Record<string, unknown>) => ({
    id: asText(row.id),
    targetType: asText(row.targetType),
    status: asText(row.status),
    deletedAt: asText(row.deletedAt),
    calfId: asText(row.calfId),
    calvingId: asText(row.calvingId),
    targetNumber: asText(row.targetNumber),
    targetName: asText(row.targetName),
    birthday: asText(row.birthday),
  }));
  return auditSoldCalfHistoryMatches(calves, sales);
}
