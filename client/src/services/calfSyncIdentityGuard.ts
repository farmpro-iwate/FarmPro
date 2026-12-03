/**
 * Conservative calf identity guard for cloud-to-device imports.
 * An explicit cloud key is needed for updates; similar ear tags and birth
 * details are only review candidates, never permission to overwrite.
 */
export type CalfIdentityEvidence = {
  calfNumber?: string; earTag?: string; identificationNumber?: string;
  birthday?: string; birthDate?: string; calvingId?: string;
  animalUid?: string;
};
const clean = (v: unknown) => typeof v === 'string' ? v.trim() : '';
const formal = (v: string) => v && !v.startsWith('TEMP-') ? v : '';
export function calfIdentityConflict(
  local: CalfIdentityEvidence, remote: CalfIdentityEvidence,
): boolean {
  const localUid = clean(local.animalUid);
  const remoteUid = clean(remote.animalUid);
  const localNumber = formal(clean(local.calfNumber || local.earTag));
  const remoteNumber = formal(clean(remote.calfNumber || remote.earTag));
  const localId = clean(local.identificationNumber);
  const remoteId = clean(remote.identificationNumber);
  const localBirth = clean(local.birthday || local.birthDate).slice(0, 10);
  const remoteBirth = clean(remote.birthday || remote.birthDate).slice(0, 10);
  const localCalving = clean(local.calvingId);
  const remoteCalving = clean(remote.calvingId);
  return Boolean(
    (localUid && remoteUid && localUid !== remoteUid) ||
    (localId && remoteId && localId !== remoteId) ||
    (localBirth && remoteBirth && localBirth !== remoteBirth) ||
    (localNumber && remoteNumber && localNumber !== remoteNumber) ||
    (localCalving && remoteCalving && localCalving !== remoteCalving)
  );
}
export function hasLegacyCalfIdentityHint(
  local: CalfIdentityEvidence, remote: CalfIdentityEvidence,
): boolean {
  const a = clean(local.calvingId), b = clean(remote.calvingId);
  const i = clean(local.identificationNumber), j = clean(remote.identificationNumber);
  const n = formal(clean(local.calfNumber || local.earTag));
  const m = formal(clean(remote.calfNumber || remote.earTag));
  return Boolean((a && b && a === b) || (i && j && i === j) || (n && m && n === m));
}

/** Reject cloud imports that would create two local rows for the same immutable UID. */
export function calfUidCollidesWithAnotherLocalRow(
  remote: { id: string; animalUid?: string },
  localRows: readonly { id: number; animalUid?: string; syncRecordId?: string; calvingId?: string }[],
): boolean {
  const uid = clean(remote.animalUid);
  if (!uid) return false;
  return localRows.some(row => clean(row.animalUid) === uid &&
    (row.syncRecordId || (row.calvingId ? `calving:${row.calvingId}` : '')) !== remote.id);
}

/**
 * Reject ambiguous cloud batches before any record is imported.
 * Count even deleted rows carrying the same UID: a tombstone and live record
 * sharing an identity must be examined, not silently chosen by arrival order.
 */
export function calfCloudUidIsAmbiguous(
  remote: { id: string; animalUid?: string },
  cloudRows: readonly { id: string; animalUid?: string; deletedAt?: string }[],
): boolean {
  const uid = clean(remote.animalUid);
  if (!uid) return false;
  return cloudRows.filter(row => clean(row.animalUid) === uid).length !== 1;
}

/**
 * Conservative safeguard for a NEW cloud key: an existing local row sharing
 * formal calf number or identification number must be reviewed before a
 * second row is imported. This does not merge the two calves or delete data.
 */
export function calfCloudIdentityHintsAnotherLocalRow(
  remote: { id: string; calfNumber?: string; identificationNumber?: string; animalUid?: string },
  localRows: readonly { id: number; syncRecordId?: string; calfNumber?: string; identificationNumber?: string; animalUid?: string }[],
): boolean {
  const remoteTag = formal(clean(remote.calfNumber));
  const remoteIdentification = clean(remote.identificationNumber);
  if (!remoteTag && !remoteIdentification) return false;
  return localRows.some(local => {
    const localKey = clean(local.syncRecordId);
    if (localKey === remote.id) return false;
    const localTag = formal(clean(local.calfNumber));
    const localIdentification = clean(local.identificationNumber);
    return Boolean(
      remoteTag && localTag && remoteTag === localTag ||
      remoteIdentification && localIdentification && remoteIdentification === localIdentification
    );
  });
}
