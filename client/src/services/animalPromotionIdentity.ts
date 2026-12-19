import { sameAnimalUid, validAnimalUid } from './animalUidIdentity';
type Source = { id: string | number; syncRecordId?: string; calvingId?: string; animalUid?: string; deletedAt?: string };
export function promotionSourceSyncId(calf: Source): string | undefined {
  const value = calf.syncRecordId || (calf.calvingId ? `calving:${calf.calvingId}` : '');
  return /^(?:manual-calf:|calving:)\S+$/.test(value) ? value : undefined;
}
export function matchingPromotionSource(
  calves: readonly Source[], cow: { animalUid?: string; sourceCalfSyncId?: string },
): { conflict: boolean; source?: Source } {
  if (cow.sourceCalfSyncId === undefined) return {
    conflict: calves.some(c => sameAnimalUid(c.animalUid,cow.animalUid)),
  };
  if (!/^(?:manual-calf:|calving:)\S+$/.test(cow.sourceCalfSyncId) || !validAnimalUid(cow.animalUid)) return { conflict:true };
  const candidates = calves.filter(c => promotionSourceSyncId(c) === cow.sourceCalfSyncId || sameAnimalUid(c.animalUid,cow.animalUid));
  if (!candidates.length) return { conflict: false };
  const source = candidates.length === 1 ? candidates[0] : undefined;
  return source && !source.deletedAt && promotionSourceSyncId(source) === cow.sourceCalfSyncId &&
    sameAnimalUid(source.animalUid,cow.animalUid) ? { conflict:false,source } : { conflict:true };
}
