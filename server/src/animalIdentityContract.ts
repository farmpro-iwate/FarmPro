/**
 * Proposal contract only. This module is NOT connected to production reads/writes.
 *
 * Local numeric keys, ear tags, birth dates and unverified calving IDs are
 * evidence for review, never authority for cross-device identity matching.
 */
export type AnimalIdentityEvidence = {
  farmId?: string;
  animalUid?: string;
  localId?: number | string;
  earTag?: string;
  birthday?: string;
  calvingId?: string;
};

export type AnimalIdentityRelation =
  | { status: 'same'; reason: 'CANONICAL_UID_MATCH' }
  | { status: 'different'; reason: 'CANONICAL_UID_MISMATCH' | 'FARM_MISMATCH' }
  | { status: 'unresolved'; reason: 'MISSING_FARM' | 'UNVERIFIED_LEGACY_IDENTITY' | 'PARTIAL_CANONICAL_UID' };

/**
 * This classification MUST NOT be used to authorize a write by itself.
 * A future writer must additionally validate entity ownership and revision.
 */
export function compareAnimalIdentity(
  left: Readonly<AnimalIdentityEvidence>,
  right: Readonly<AnimalIdentityEvidence>,
): AnimalIdentityRelation {
  const leftFarm = String(left.farmId || '').trim();
  const rightFarm = String(right.farmId || '').trim();
  if (!leftFarm || !rightFarm) return { status: 'unresolved', reason: 'MISSING_FARM' };
  if (leftFarm !== rightFarm) return { status: 'different', reason: 'FARM_MISMATCH' };

  const leftUid = String(left.animalUid || '').trim();
  const rightUid = String(right.animalUid || '').trim();
  if (leftUid && rightUid) return leftUid === rightUid
    ? { status: 'same', reason: 'CANONICAL_UID_MATCH' }
    : { status: 'different', reason: 'CANONICAL_UID_MISMATCH' };
  if (leftUid || rightUid) return { status: 'unresolved', reason: 'PARTIAL_CANONICAL_UID' };

  // Do not infer animal identity from device-local IDs, calf numbers, or
  // birthday / mother / sex — even if several legacy fields agree.
  return { status: 'unresolved', reason: 'UNVERIFIED_LEGACY_IDENTITY' };
}
