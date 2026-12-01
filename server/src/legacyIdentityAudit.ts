/**
 * Read-only identity migration audit prototype.
 *
 * This pure function never modifies local records, cloud rows, sale status,
 * financial values, or any persisted identity mapping. It is NOT wired into
 * FarmPro's production read, write, or sync paths.
 *
 * "verified" means an explicit, previously reviewed exact identity mapping
 * from a trusted future migration process; this function does NOT establish
 * that trust, validate a signature, or claim legacy records are already safe.
 */
export type LegacyAnimalReference = Readonly<{
  farmId: string;
  sourceDeviceId: string;
  sourceStore: string;
  localRecordId: string | number;
  animalUid?: string;
  earTag?: string;
  birthday?: string;
  calvingId?: string;
}>;

export type VerifiedIdentityMapping = Readonly<{
  farmId: string;
  sourceDeviceId: string;
  sourceStore: string;
  localRecordId: string | number;
  animalUid: string;
  verified: boolean;
  reviewId: string;
}>;

export type LegacyIdentityResolution =
  | { status: 'resolved'; animalUid: string; via: 'RECORD_UID' | 'VERIFIED_MAPPING' }
  | { status: 'unresolved'; reason: 'MISSING_CONTEXT' | 'UNVERIFIED_LEGACY_REFERENCE' | 'UNVERIFIED_MAPPING' }
  | { status: 'conflict'; reason: 'MULTIPLE_UIDS' | 'RECORD_MAPPING_DISAGREEMENT' };

const clean = (value: unknown) => String(value ?? '').trim();

function key(farmId: string, deviceId: string, store: string, id: string | number) {
  // Encode each component to prevent delimiter ambiguity.
  return JSON.stringify([farmId, deviceId, store, clean(id)]);
}

/**
 * Resolves only an exact reviewed device/farm/store/local-ID mapping or an
 * already assigned canonical animalUid. Never guesses by ear tag, birth date,
 * calvingId, or a raw numeric ID from a different device.
 *
 * A future database writer must independently check farm authorization,
 * mapping provenance, optimistic revisions, and audit-log durability.
 */
export function auditLegacyAnimalReference(
  reference: LegacyAnimalReference,
  mappings: readonly VerifiedIdentityMapping[],
): LegacyIdentityResolution {
  const farmId = clean(reference.farmId);
  const deviceId = clean(reference.sourceDeviceId);
  const store = clean(reference.sourceStore);
  const localId = clean(reference.localRecordId);
  if (!farmId || !deviceId || !store || !localId) {
    return { status: 'unresolved', reason: 'MISSING_CONTEXT' };
  }

  const targetKey = key(farmId, deviceId, store, localId);
  const matching = mappings.filter(row =>
    key(clean(row.farmId), clean(row.sourceDeviceId), clean(row.sourceStore), row.localRecordId) === targetKey,
  );
  const reviewed = matching.filter(row =>
    row.verified === true && Boolean(clean(row.reviewId)) && Boolean(clean(row.animalUid)),
  );
  const reviewedUids = [...new Set(reviewed.map(row => clean(row.animalUid)))];
  if (reviewedUids.length > 1) return { status: 'conflict', reason: 'MULTIPLE_UIDS' };

  const recordUid = clean(reference.animalUid);
  if (recordUid && reviewedUids.length === 1 && recordUid !== reviewedUids[0]) {
    return { status: 'conflict', reason: 'RECORD_MAPPING_DISAGREEMENT' };
  }

  // If a candidate mapping for this exact local row has not been reviewed,
  // do not silently bypass it, even if the record carries an animalUid.
  if (matching.length !== reviewed.length || (matching.length > 0 && reviewedUids.length === 0)) {
    return { status: 'unresolved', reason: 'UNVERIFIED_MAPPING' };
  }
  if (recordUid) return { status: 'resolved', animalUid: recordUid, via: 'RECORD_UID' };
  if (reviewedUids.length === 1) {
    return { status: 'resolved', animalUid: reviewedUids[0], via: 'VERIFIED_MAPPING' };
  }
  return { status: 'unresolved', reason: 'UNVERIFIED_LEGACY_REFERENCE' };
}
