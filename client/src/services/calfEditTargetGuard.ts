/**
 * Temporary guard for legacy calves, before canonical animalUid migration.
 * This compares the animal opened in the editor to the animal currently
 * stored under the same device-local numeric id. It cannot replace animalUid.
 */
export type CalfEditTarget = {
  farmId: string | null;
  syncRecordId: string;
  calvingId: string;
  identificationNumber: string;
  calfNumber: string;
  birthday: string;
};

type CalfIdentityFields = {
  syncRecordId?: unknown;
  calvingId?: unknown;
  identificationNumber?: unknown;
  calfNumber?: unknown;
  birthday?: unknown;
};

const identityValue = (value: unknown) => String(value ?? '').trim();

export function snapshotCalfEditTarget(
  calf: CalfIdentityFields,
  farmId: string | null,
): CalfEditTarget {
  return {
    farmId,
    syncRecordId: identityValue(calf.syncRecordId),
    calvingId: identityValue(calf.calvingId),
    identificationNumber: identityValue(calf.identificationNumber),
    calfNumber: identityValue(calf.calfNumber),
    birthday: identityValue(calf.birthday),
  };
}

export function matchesCalfEditTarget(
  current: CalfIdentityFields,
  currentFarmId: string | null,
  opened: CalfEditTarget,
): boolean {
  if (opened.farmId !== currentFarmId) return false;
  const actual = snapshotCalfEditTarget(current, currentFarmId);
  // No identity-bearing attributes at all: block unsafe writes.
  if (!opened.syncRecordId && !opened.calvingId &&
      !opened.identificationNumber && !opened.calfNumber) return false;
  return actual.syncRecordId === opened.syncRecordId &&
    actual.calvingId === opened.calvingId &&
    actual.identificationNumber === opened.identificationNumber &&
    actual.calfNumber === opened.calfNumber &&
    actual.birthday === opened.birthday;
}
