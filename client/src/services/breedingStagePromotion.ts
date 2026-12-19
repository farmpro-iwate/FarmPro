import { hasBreedingAnimalLink,resolveBoundBreedingCow } from './breedingAnimalLink';
import type { Breeding } from '../types/breeding';
import type { Cattle, CattleInput } from '../types/cattle';

const text = (value: unknown) => String(value ?? '').trim();

/**
 * A pregnancy diagnosis promotes the SAME cattle row. A mating, empty
 * diagnosis or ambiguous ear tag must never create/merge another cattle row.
 * This does not reconcile historical calves, or repair duplicated records.
 */
export function findEligibleHeiferForPromotion(
  record: Pick<Breeding, 'cowEarTag' | 'cowName' | 'pregnancyResult' | 'pregnancyCheckDate' | 'targetAnimalUid' | 'targetAnimalSyncId' | 'targetAnimalKind'>,
  cattle: readonly Cattle[],
): Cattle | null {
  if (text(record.pregnancyResult) !== '受胎' || !text(record.pregnancyCheckDate)) return null;
  if (hasBreedingAnimalLink(record)) {
    const cow=resolveBoundBreedingCow(record,cattle) as Cattle|undefined;
    return cow?.stage==='育成牛' && cow.sex==='雌' ? cow : null;
  }
  const ear = text(record.cowEarTag);
  const name = text(record.cowName);
  if (!ear || !name) return null;
  const candidates = cattle.filter(c => !('deletedAt' in c && c.deletedAt) && text(c.earTag) === ear);
  if (candidates.length !== 1) return null;
  const cow = candidates[0];
  if (cow.stage !== '育成牛' || cow.sex !== '雌' || text(cow.name) !== name) return null;
  return cow;
}

/**
 * Called only after a breeding record was successfully saved.
 * The same cattle ID is updated; no new cow/calf record is created.
 */
export async function promoteSavedHeifer(
  saved: Pick<Breeding, 'cowEarTag' | 'cowName' | 'pregnancyResult' | 'pregnancyCheckDate' | 'targetAnimalUid' | 'targetAnimalSyncId' | 'targetAnimalKind'>,
  access: {
    listCattle: () => Promise<Cattle[]>;
    updateExistingCattle: (id: string, input: CattleInput) => Promise<unknown>;
  },
): Promise<boolean> {
  if (text(saved.pregnancyResult) !== '受胎' || !text(saved.pregnancyCheckDate)) return false;
  const cow = findEligibleHeiferForPromotion(saved, await access.listCattle());
  if (!cow) return false;
  await access.updateExistingCattle(String(cow.id), {
    ...cow,
    identificationNumber: cow.identificationNumber ?? '',
    stage: '繁殖牛',
  });
  return true;
}

/**
 * Sequencing contract: the formal breeding record must finish saving before
 * the separate cattle-stage update starts. An unsuccessful save never promotes.
 */
export async function saveBreedingThenPromote<T extends Breeding>(
  save: () => Promise<T>,
  promote: (saved: T) => Promise<void>,
): Promise<T> {
  const saved = await save();
  await promote(saved);
  return saved;
}
