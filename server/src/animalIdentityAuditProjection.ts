/**
 * Issue #947: server-side allowlist for future authenticated, farm-scoped
 * animal identity audit. This is a pure projection, NOT an HTTP endpoint.
 * No writes, UID generation, reconciliation or client-side filtering.
 */
import type { SyncedCalfRecord } from './calfSyncStore';
import type { SyncedCattleRecord } from './cattleRecordSyncStore';

export type AuditIdentityRow = {
  id: string;
  animalUid?: string;
  identificationNumber?: string;
  calfNumber?: string;
  earTag?: string;
  birthday?: string;
  calvingId?: string;
  milkEndDate?: string;
  managementStatus?: string;
  sourceCalfId?: number;
  cloudUpdatedAt?: string;
  deletedAt?: string;
};

export type FarmIdentityAuditPayload = {
  version: 1;
  counts: { calves: number; cattle: number };
  /** Identity-only source rows, including tombstones (never silently deduplicated). */
  calves: AuditIdentityRow[];
  cattle: AuditIdentityRow[];
  /** False until the server can capture cattle and calves in one revision. */
  atomicSnapshot: false;
};

function trimmed(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function pickText<T extends keyof AuditIdentityRow>(
  destination: AuditIdentityRow, key: T, value: unknown,
): void {
  const text = trimmed(value);
  if (text) (destination as Record<string, unknown>)[key] = text;
}

function projectCalf(row: SyncedCalfRecord): AuditIdentityRow {
  const result: AuditIdentityRow = { id: String(row.id) };
  // Future UID is intentionally optional while legacy records remain.
  pickText(result, 'animalUid', (row as SyncedCalfRecord & { animalUid?: string }).animalUid);
  pickText(result, 'identificationNumber', row.identificationNumber);
  pickText(result, 'calfNumber', row.calfNumber);
  pickText(result, 'birthday', row.birthday);
  pickText(result, 'calvingId', row.calvingId);
  // Empty is a meaningful not-ended state; preserve it rather than omit.
  if (typeof row.milkEndDate === 'string') result.milkEndDate = row.milkEndDate.trim();
  pickText(result, 'managementStatus', row.managementStatus);
  pickText(result, 'cloudUpdatedAt', row.cloudUpdatedAt);
  pickText(result, 'deletedAt', row.deletedAt);
  return result;
}

function projectCattle(row: SyncedCattleRecord): AuditIdentityRow {
  const result: AuditIdentityRow = { id: String(row.id) };
  pickText(result, 'animalUid', (row as SyncedCattleRecord & { animalUid?: string }).animalUid);
  pickText(result, 'identificationNumber', row.identificationNumber);
  pickText(result, 'earTag', row.earTag);
  pickText(result, 'birthday', row.birthday);
  if (typeof row.sourceCalfId === 'number' && Number.isSafeInteger(row.sourceCalfId))
    result.sourceCalfId = row.sourceCalfId;
  pickText(result, 'cloudUpdatedAt', row.cloudUpdatedAt);
  pickText(result, 'deletedAt', row.deletedAt);
  return result;
}

/** Caller must authenticate and scope reads to a single farm BEFORE calling. */
export function projectFarmAnimalIdentities(
  calves: readonly SyncedCalfRecord[],
  cattle: readonly SyncedCattleRecord[],
): FarmIdentityAuditPayload {
  return {
    version: 1,
    counts: { calves: calves.length, cattle: cattle.length },
    calves: calves.map(projectCalf),
    cattle: cattle.map(projectCattle),
    atomicSnapshot: false,
  };
}
