import {validAnimalUid,sameAnimalUid} from './animalUidIdentity';
import {hasBreedingAnimalLink,resolveBoundBreedingCow,bindNewBreedingAnimal,retainBreedingAnimalLink,sameBreedingAnimalLink} from './breedingAnimalLink';
import {promotionSourceSyncId} from './animalPromotionIdentity';
type Row=Readonly<Record<string,any>>;
export const hasCalvingMotherLink=hasBreedingAnimalLink;
export const resolveCalvingMother=resolveBoundBreedingCow;
export const hasCalvingChildLink=(row:Row)=>row.calfAnimalUid!==undefined||row.calfSyncRecordId!==undefined;
export const hasPortableCalving=(row:Row)=>hasCalvingMotherLink(row)||hasCalvingChildLink(row);
export function validCalvingChildLink(row:Row) {
  return validAnimalUid(row.calfAnimalUid) && row.calfSyncRecordId===`calving:${row.id}` && row.registeredToCalfLedger===true;
}
export function bindCalvingMother(row:Row,cows:readonly Row[]) {
  return bindNewBreedingAnimal({...row,cowEarTag:row.cowId},cows,row.cattleId?String(row.cattleId):undefined);
}
export function retainCalvingLinks(current:Row,input:Row) {
  const mother=retainBreedingAnimalLink({...current,cowEarTag:current.cowId},{...input,cowEarTag:input.cowId});
  if (['calfAnimalUid','calfSyncRecordId','parentageAtCalving'].some(key=>input[key]!==undefined&&JSON.stringify(input[key])!==JSON.stringify(current[key])) ||
      (hasCalvingChildLink(current) && (input.registeredToCalfLedger===false || input.calfId && input.calfId!==current.calfId))) {
    throw new Error('分娩記録と産子の共通IDは変更できません。');
  }
  return mother.targetAnimalUid!==undefined?{...mother,targetAnimalKind:'cattle' as const}:{};
}
export function comparableCalvingLinks(local:Row,remote:Row) {
  if (!sameBreedingAnimalLink(local,remote)) return false;
  if (hasCalvingChildLink(local)) return local.calfAnimalUid===remote.calfAnimalUid && local.calfSyncRecordId===remote.calfSyncRecordId;
  return !hasCalvingChildLink(remote) || (!local.registeredToCalfLedger && validCalvingChildLink(remote));
}
export function resolveCalvingChild(row:Row,calves:readonly Row[]):Row|undefined {
  if (!row.id) return undefined;
  if (!hasCalvingChildLink(row)) {
    const candidates=calves.filter(c=>String(c.calvingId||'')===String(row.id));
    return candidates.length===1&&!candidates[0].deletedAt?candidates[0]:undefined;
  }
  if (!validCalvingChildLink(row)) return undefined;
  const candidates=calves.filter(c=>sameAnimalUid(c.animalUid,row.calfAnimalUid)||promotionSourceSyncId(c as any)===row.calfSyncRecordId||String(c.calvingId||'')===String(row.id));
  const calf=candidates.length===1?candidates[0]:undefined;
  return calf&&!calf.deletedAt&&sameAnimalUid(calf.animalUid,row.calfAnimalUid)&&promotionSourceSyncId(calf as any)===row.calfSyncRecordId&&String(calf.calvingId)===String(row.id)?calf:undefined;
}
/** Cloud records never carry a bound local primary key. */
export function portableCalvingWire<T extends Row>(row:T):T {
  const {calvingSyncFreeEditPending:_free,calvingPortableSyncPending:_pending,calvingPortableSyncOwner:_owner,cloudUpdatedAt:_rev,...business}=row;
  return {...business,...(hasCalvingMotherLink(row)?{cattleId:''}:{}),...(hasCalvingChildLink(row)?{calfId:''}:{})} as unknown as T;
}
export function localizeCalving<T extends Row>(row:T,cows:readonly Row[],calves:readonly Row[]):T {
  return {...row,...(hasCalvingMotherLink(row)?{cattleId:String(resolveCalvingMother(row,cows)?.id??'')}:{}),
    ...(hasCalvingChildLink(row)?{calfId:String(resolveCalvingChild(row,calves)?.id??'')}:{})};
}

/** Legacy keys belong to the sending IndexedDB, never to the receiving one.
 * Do not assign an animal UID or infer historical identity from a short tag.
 * A pre-existing local reference may be kept only if its recorded identity
 * still agrees with exactly one local cow. A calf needs the explicit calving ID.
 */
export function localizeReceivedCalving<T extends Row>(row:T, original:Row|undefined, cows:readonly Row[], calves:readonly Row[]):T {
  const result:Row=localizeCalving(row,cows,calves);
  const text=(v:unknown)=>String(v??'').trim();
  if (!hasCalvingMotherLink(row) && (row.cattleId!==undefined || original?.cattleId!==undefined)) {
    const tag=text(row.cowId), name=text(row.cowName);
    const candidates=cows.filter(cow=>tag && text(cow.earTag)===tag);
    const cow=candidates.length===1?candidates[0]:undefined;
    const confirmed=Boolean(cow && !cow.deletedAt && name && text(cow.name)===name &&
      original && text(original.cowId)===tag && text(original.cowName)===name &&
      text(original.cattleId) && text(original.cattleId)===text(cow.id));
    return localizeLegacyChild({...result,cattleId:confirmed?text(cow?.id):''} as T,original,calves);
  }
  return localizeLegacyChild(result as T,original,calves);
}

function localizeLegacyChild<T extends Row>(row:T,original:Row|undefined,calves:readonly Row[]):T {
  if (hasCalvingChildLink(row) || (row.calfId===undefined && original?.calfId===undefined)) return row;
  const child=row.registeredToCalfLedger===true?resolveCalvingChild(row,calves):undefined;
  return {...row,calfId:String(child?.id??'')};
}
