/**
 * Issue #947: read-only two-pass observation for the isolated audit router.
 * This detects changed ledger content across the capture window but cannot
 * prove an atomic snapshot (ABA, concurrent writes after the second read).
 */
import type { SyncedCalfRecord } from './calfSyncStore';
import type { SyncedCattleRecord } from './cattleRecordSyncStore';
import { readExistingAnimalAuditLedger } from './animalAuditReadOnlyLedger';
import { projectFarmAnimalIdentities, type FarmIdentityAuditPayload } from './animalIdentityAuditProjection';

export type AuditReadPair = {
  calves: SyncedCalfRecord[];
  cattle: SyncedCattleRecord[];
};
export type AuditReadDependencies = {
  readCalves: () => Promise<SyncedCalfRecord[]>;
  readCattle: () => Promise<SyncedCattleRecord[]>;
};
const defaultDependencies: AuditReadDependencies = {
  readCalves: () => readExistingAnimalAuditLedger<SyncedCalfRecord>('calves-sync.json'),
  readCattle: () => readExistingAnimalAuditLedger<SyncedCattleRecord>('cattle-record-sync.json'),
};

/**
 * An observed mismatch is rejected rather than returning an inconsistent
 * cattle/calf combination. Never call this an atomic or migration-ready read.
 */
export async function readObservedStableAnimalIdentities(
  dependencies: AuditReadDependencies = defaultDependencies,
): Promise<FarmIdentityAuditPayload> {
  const firstCalves = await dependencies.readCalves();
  const firstCattle = await dependencies.readCattle();
  const secondCalves = await dependencies.readCalves();
  const secondCattle = await dependencies.readCattle();
  if (JSON.stringify(firstCalves) !== JSON.stringify(secondCalves) ||
      JSON.stringify(firstCattle) !== JSON.stringify(secondCattle)) {
    throw new Error('AUDIT_SNAPSHOT_CHANGED_DURING_READ');
  }
  return projectFarmAnimalIdentities(secondCalves, secondCattle);
}
