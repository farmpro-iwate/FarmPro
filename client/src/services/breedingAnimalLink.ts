import { validAnimalUid,sameAnimalUid } from './animalUidIdentity';
import { makeTreatmentAnimalLink,hasTreatmentAnimalLink,type TreatmentAnimalLink } from './treatmentAnimalLink';
type Row=Readonly<Record<string,any>>;
const text=(v:unknown)=>String(v??'').trim();
export const hasBreedingAnimalLink=hasTreatmentAnimalLink;
export const breedingLinkKeys=['targetAnimalUid','targetAnimalSyncId','targetAnimalKind'] as const;
export function sameBreedingAnimalLink(a:Row,b:Row):boolean {
  return breedingLinkKeys.every(k=>a[k]===b[k]);
}
function valid(row:Row) {
  return row.targetAnimalKind==='cattle' && validAnimalUid(row.targetAnimalUid) &&
    typeof row.targetAnimalSyncId==='string' && /^(?:idn:|ear:)\S+$/.test(row.targetAnimalSyncId);
}
/** Portable link beats mutable ear tags/names; no fallback after a conflict. */
export function boundBreedingMatch(row:Row,cow:Row):'match'|'other'|'uncertain' {
  if (!valid(row)) return 'uncertain';
  const sameUid=sameAnimalUid(row.targetAnimalUid,cow.animalUid);
  const sameId=row.targetAnimalSyncId===cow.syncId;
  if (sameUid && sameId && !cow.deletedAt) return 'match';
  if (sameUid || sameId) return 'uncertain';
  return 'other';
}
export function resolveBoundBreedingCow(row:Row,cows:readonly Row[]):Row|undefined {
  if (!valid(row)) return undefined;
  const candidates=cows.filter(cow=>sameAnimalUid(row.targetAnimalUid,cow.animalUid)||row.targetAnimalSyncId===cow.syncId);
  return candidates.length===1 && boundBreedingMatch(row,candidates[0])==='match'?candidates[0]:undefined;
}
export function bindNewBreedingAnimal(input:Row,cows:readonly Row[],selectedId?:string):TreatmentAnimalLink {
  const active=cows.filter(cow=>!cow.deletedAt);
  const matches=active.filter(cow=>text(cow.earTag)===text(input.cowEarTag));
  const candidate=matches.length===1?matches[0]:undefined;
  if (hasBreedingAnimalLink(input)) {
    const bound=resolveBoundBreedingCow(input,cows);
    if (!bound || bound!==candidate || text(bound.name)!==text(input.cowName) ||
        (selectedId && text(bound.id)!==selectedId)) throw new Error('選択した繁殖対象牛を確認できません。');
    return makeTreatmentAnimalLink(bound,'cattle');
  }
  if (selectedId && (!candidate || text(candidate.id)!==selectedId || text(candidate.name)!==text(input.cowName))) {
    throw new Error('選択した繁殖対象牛が変更されました。牛台帳から選び直してください。');
  }
  if (matches.some(cow=>cow.animalUid!==undefined)) {
    if (!candidate || text(candidate.name)!==text(input.cowName)) throw new Error('対象牛の共通IDを一意に確認できません。');
    const link=makeTreatmentAnimalLink(candidate,'cattle');
    if (!resolveBoundBreedingCow(link,cows)) throw new Error('対象牛の共通IDが重複しています。');
    return link;
  }
  // Existing legacy and manually entered historical records retain their format.
  return {};
}
export function retainBreedingAnimalLink(current:Row,input:Row):TreatmentAnimalLink {
  if (!hasBreedingAnimalLink(current)) {
    if (hasBreedingAnimalLink(input)) throw new Error('既存の繁殖記録に共通IDを自動追加できません。');
    return {};
  }
  if (!valid(current) || breedingLinkKeys.some(k=>input[k]!==undefined&&input[k]!==current[k]) ||
      text(input.cowEarTag)!==text(current.cowEarTag) || text(input.cowName)!==text(current.cowName)) {
    throw new Error('共通ID付き繁殖記録の対象牛は編集で変更できません。');
  }
  return {targetAnimalUid:current.targetAnimalUid,targetAnimalSyncId:current.targetAnimalSyncId,targetAnimalKind:'cattle'};
}
