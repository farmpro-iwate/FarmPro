/**
 * Issue #947: compare two identity-only captures from one source.
 *
 * A changed pair cannot be used as stable evidence. An unchanged pair is
 * only an observation, NOT a proof that no update happened between reads
 * (ABA changes, clock skew, and writes to non-identity fields are invisible).
 *
 * Pure function. Never accesses devices, cloud, filesystem or storage.
 */
import type { SnapshotPreparation } from './animalSnapshotPreparation';
import type { AnimalSnapshotSource } from './animalCrossSnapshotAudit';

export type DoubleReadResult = {
  source: AnimalSnapshotSource;
  farmId: string;
  stableIdentityObservation: boolean;
  reviewRequired: boolean;
  reasons: string[];
  beforeRows: { calves: number; cattle: number };
  afterRows: { calves: number; cattle: number };
  migrationAllowed: false;
};

const stable = (value: unknown): string => {
  if (Array.isArray(value)) return JSON.stringify(value.map(stable).sort());
  if (!value || typeof value !== 'object') return JSON.stringify(value);
  const normalized = Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, entry]) => [key, stable(entry)]),
  );
  return JSON.stringify(normalized);
};

export function auditDoubleReadIdentity(
  before: SnapshotPreparation,
  after: SnapshotPreparation,
): DoubleReadResult {
  const a = before.snapshot;
  const b = after.snapshot;
  if (a.source !== b.source || !a.farmId || a.farmId !== b.farmId)
    throw new Error('同一の取得元・農場の記録のみ比較できます。');
  const reasons: string[] = [];
  if (before.rawCounts.calves !== a.calves.length ||
      before.rawCounts.cattle !== a.cattle.length ||
      after.rawCounts.calves !== b.calves.length ||
      after.rawCounts.cattle !== b.cattle.length)
    throw new Error('元レコード数が一致しません。');

  if (before.rawCounts.calves !== after.rawCounts.calves ||
      before.rawCounts.cattle !== after.rawCounts.cattle)
    reasons.push('raw-row-count-changed');
  if (stable(a.calves) !== stable(b.calves) || stable(a.cattle) !== stable(b.cattle))
    reasons.push('identity-fields-changed');
  if (stable(before.duplicateLocalKeys) !== stable(after.duplicateLocalKeys))
    reasons.push('duplicate-local-keys-changed');

  return {
    source: a.source,
    farmId: a.farmId,
    stableIdentityObservation: reasons.length === 0,
    reviewRequired: reasons.length > 0,
    reasons,
    beforeRows: { ...before.rawCounts },
    afterRows: { ...after.rawCounts },
    migrationAllowed: false,
  };
}
