import type { Breeding } from '../types/breeding';
import type { Cattle } from '../types/cattle';

const text = (value: unknown) => String(value ?? '').trim();

/**
 * A pregnancy diagnosis promotes the SAME cattle row. A mating, empty
 * diagnosis or ambiguous ear tag must never create/merge another cattle row.
 * This does not reconcile historical calves, or repair duplicated records.
 */
export function findEligibleHeiferForPromotion(
  record: Pick<Breeding, 'cowEarTag' | 'cowName' | 'pregnancyResult' | 'pregnancyCheckDate'>,
  cattle: readonly Cattle[],
): Cattle | null {
  if (text(record.pregnancyResult) !== '受胎' || !text(record.pregnancyCheckDate)) return null;
  const ear = text(record.cowEarTag);
  const name = text(record.cowName);
  if (!ear || !name) return null;
  const candidates = cattle.filter(c => !('deletedAt' in c && c.deletedAt) && text(c.earTag) === ear);
  if (candidates.length !== 1) return null;
  const cow = candidates[0];
  if (cow.stage !== '育成牛' || cow.sex !== '雌' || text(cow.name) !== name) return null;
  return cow;
}
