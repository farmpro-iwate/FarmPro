import type { Calf } from '../types/calf';
import type { Cattle } from '../types/cattle';
import { promotionSourceSyncId } from './animalPromotionIdentity';

const text = (value: unknown) => String(value ?? '').trim();

/**
 * The first calf promotion may have created its cattle row before its source
 * calf could be marked as promoted. Resume only with a verifiable strong link,
 * never create another cow or merge two existing cows on a name/number guess.
 */
export function findResumableCalfPromotion(
  calf: Pick<Calf, 'id' | 'calfNumber' | 'name' | 'birthday' | 'identificationNumber' | 'animalUid' | 'calvingId'> & { syncRecordId?: string },
  cattle: readonly Cattle[],
): Cattle | null {
  const tag = text(calf.calfNumber);
  const name = text(calf.name);
  const birthday = text(calf.birthday).slice(0, 10);
  if (!tag || /^TEMP-/i.test(tag) || !name || !birthday) return null;
  const matches = cattle.filter(cow => !('deletedAt' in cow && cow.deletedAt) &&
    text(cow.sourceCalfId) === text(calf.id));
  if (matches.length !== 1) return null;
  const cow = matches[0];
  if (calf.animalUid !== undefined || cow.animalUid !== undefined) {
    const valid = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
    if (!promotionSourceSyncId(calf) || cow.sourceCalfSyncId !== promotionSourceSyncId(calf) || !valid(calf.animalUid) || !valid(cow.animalUid) || calf.animalUid.toLowerCase() !== cow.animalUid.toLowerCase() ||
        cattle.some(other => other.id !== cow.id && valid(other.animalUid) && other.animalUid.toLowerCase() === calf.animalUid!.toLowerCase())) return null;
  }
  // Any other living cattle with the same ear tag or identification means
  // the partial promotion is not safe to complete automatically.
  if (cattle.some(other => other.id !== cow.id && !('deletedAt' in other && other.deletedAt) &&
    (text(other.earTag) === tag ||
      (text(calf.identificationNumber) && text(other.identificationNumber) === text(calf.identificationNumber))))) return null;
  if (text(cow.earTag) !== tag || text(cow.name) !== name ||
      text(cow.birthday).slice(0, 10) !== birthday) return null;
  const calfIdentity = text(calf.identificationNumber);
  const cattleIdentity = text(cow.identificationNumber);
  if (calfIdentity && cattleIdentity && calfIdentity !== cattleIdentity) return null;
  // A calf can only be promoted into an initial rearing stage by this route.
  if (cow.stage !== '育成牛' && cow.stage !== '繁殖牛') return null;
  return cow;
}
