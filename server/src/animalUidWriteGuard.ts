/**
 * Issue #947: immutable, farm-scoped animal UID for the record-sync stores.
 * The caller holds the farm/ledger write lock and supplies ONLY that farm's
 * rows, including tombstones. A revision is not proof of animal identity.
 * Existing legacy rows need a separate reviewed migration, never implicit adoption.
 */
type UidRow = { id: string; animalUid?: string; cloudUpdatedAt?: string };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function validateAnimalUidWrite(
  rows: readonly UidRow[], incoming: UidRow, existing: UidRow | undefined,
  condition: { expectedRevision?: string; createOnly: boolean },
): string | undefined {
  const supplied = incoming.animalUid;
  const stored = existing?.animalUid;
  if (supplied !== undefined && (typeof supplied !== 'string' || !uuid.test(supplied))) {
    throw new Error('ANIMAL_UID_INVALID');
  }
  if (stored !== undefined && (typeof stored !== 'string' || !uuid.test(stored))) {
    throw new Error('ANIMAL_UID_CONFLICT');
  }
  const proposed = supplied?.toLowerCase();
  const previous = stored?.toLowerCase();
  if (previous && proposed && previous !== proposed) throw new Error('ANIMAL_UID_CONFLICT');
  if (existing && !previous && proposed) throw new Error('ANIMAL_UID_REVIEW_REQUIRED');
  // UID-bearing updates require a revision; exact lost-ACK replays are
  // still recognized by the existing store after this identity check.
  if (existing && previous && condition.expectedRevision === undefined) {
    throw new Error('ANIMAL_UID_PRECONDITION_REQUIRED');
  }
  if (!existing && proposed && !condition.createOnly) throw new Error('ANIMAL_UID_PRECONDITION_REQUIRED');
  const uid = previous || proposed;
  if (uid && rows.some(row => String(row.id) !== incoming.id &&
      typeof row.animalUid === 'string' && row.animalUid.toLowerCase() === uid)) {
    throw new Error('ANIMAL_UID_CONFLICT');
  }
  // Preserve stored representation so existing UID values are never rewritten.
  return stored ?? proposed;
}
