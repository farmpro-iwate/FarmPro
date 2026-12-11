/**
 * Issue #947: explicitly prepare identity-only, in-memory snapshot input.
 * Caller supplies records; no DB open, sync, network, download or persistence.
 * Data remains sensitive (animal identity + farm ID), so never send to public CI.
 */
import type { AuditAnimalRow } from './animalUidReadinessAudit';
import type { AnimalSnapshot, AnimalSnapshotSource } from './animalCrossSnapshotAudit';

type RecordInput = Readonly<Record<string, unknown>> & { id: string | number };
export type SnapshotPreparation = {
  snapshot: AnimalSnapshot;
  duplicateLocalKeys: string[];
  /** Counts are record counts, not confirmed headcounts. */
  rawCounts: { calves: number; cattle: number };
};
const trimmed = (value: unknown) => typeof value === 'string' || typeof value === 'number'
  ? String(value).trim() : '';
const pick = (row: RecordInput, kind: 'calf' | 'cattle'): AuditAnimalRow => {
  const result: AuditAnimalRow = { id: row.id };
  for (const field of ['animalUid', 'identificationNumber', 'birthday',
    'calvingId', 'syncRecordId', 'sourceCalfId'] as const) {
    const value = trimmed(row[field]);
    if (value) result[field] = value;
  }
  if (kind === 'calf') {
    const calfNumber = trimmed(row.calfNumber);
    const earTag = trimmed(row.earTag);
    if (calfNumber) result.calfNumber = calfNumber;
    if (earTag) result.earTag = earTag;
  } else {
    const earTag = trimmed(row.earTag);
    if (earTag) result.earTag = earTag;
  }
  return result;
};
/** Never treats a coincident cattle and calf local id as a duplicate. */
export function prepareAnimalIdentitySnapshot(
  farmId: string,
  source: AnimalSnapshotSource,
  calves: readonly RecordInput[],
  cattle: readonly RecordInput[],
): SnapshotPreparation {
  if (!trimmed(farmId)) throw new Error('農場IDが必要です。');
  if (!['pc', 'phone', 'cloud'].includes(source)) throw new Error('取得元が不正です。');
  const duplicates: string[] = [];
  const convert = (rows: readonly RecordInput[], kind: 'calf' | 'cattle') => {
    const keys = new Set<string>();
    return rows.map(row => {
      if (typeof row?.id !== 'string' && typeof row?.id !== 'number')
        throw new Error('IDがない記録があります。');
      const localKey = String(row.id);
      if (keys.has(localKey)) duplicates.push(`${kind}:${localKey}`);
      keys.add(localKey);
      return pick(row, kind);
    });
  };
  const selectedCalves = convert(calves, 'calf');
  const selectedCattle = convert(cattle, 'cattle');
  return {
    snapshot: { farmId: trimmed(farmId), source, calves: selectedCalves, cattle: selectedCattle },
    duplicateLocalKeys: [...new Set(duplicates)].sort(),
    rawCounts: { calves: calves.length, cattle: cattle.length },
  };
}
