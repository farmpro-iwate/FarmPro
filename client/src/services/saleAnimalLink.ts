import {validAnimalUid,sameAnimalUid} from './animalUidIdentity';
import {promotionSourceSyncId} from './animalPromotionIdentity';
type Row=Readonly<Record<string,any>>;
export const saleLinkKeys=['targetAnimalUid','targetAnimalSyncId','targetAnimalKind'] as const;
export type SaleAnimalLink={targetAnimalUid?:string;targetAnimalSyncId?:string;targetAnimalKind?:'calf'|'cattle'};
const clean=(x:unknown)=>String(x??'').trim();
export const hasSaleAnimalLink=(row:Row)=>saleLinkKeys.some(key=>row[key]!==undefined);
export function sameSaleAnimalLink(a:Row,b:Row):boolean{return saleLinkKeys.every(k=>a[k]===b[k]);}
const kindOf=(r:Row)=>r.targetType==='子牛'?'calf':r.targetType==='成牛'?'cattle':undefined;
function stableId(row:Row,kind:'calf'|'cattle'){
 return kind==='calf'?promotionSourceSyncId(row as any):typeof row.syncId==='string'&&/^(?:idn:|ear:)\S+$/.test(row.syncId)?row.syncId:undefined;
}
export function validSaleAnimalLink(row:Row) {
 const kind=kindOf(row);
 return !!kind&&row.targetAnimalKind===kind&&validAnimalUid(row.targetAnimalUid)&&typeof row.targetAnimalSyncId==='string'&&(kind==='calf'?/^(?:calving:|manual-calf:)\S+$/:/^(?:idn:|ear:)\S+$/).test(row.targetAnimalSyncId);
}
export function matchesSaleAnimalLink(sale:Row,animal:Row,kind:'calf'|'cattle') {
 return validSaleAnimalLink(sale)&&sale.targetAnimalKind===kind&&!animal.deletedAt&&sameAnimalUid(sale.targetAnimalUid,animal.animalUid)&&sale.targetAnimalSyncId===stableId(animal,kind);
}
export function resolveSaleAnimal(sale:Row,rows:readonly Row[],kind:'calf'|'cattle'):Row|undefined {
 if(!validSaleAnimalLink(sale)||sale.targetAnimalKind!==kind)return undefined;
 const candidates=rows.filter(row=>sameAnimalUid(row.animalUid,sale.targetAnimalUid)||stableId(row,kind)===sale.targetAnimalSyncId);
 return candidates.length===1&&matchesSaleAnimalLink(sale,candidates[0],kind)?candidates[0]:undefined;
}
export function bindNewSaleAnimal(input:Row,calves:readonly Row[],cattle:readonly Row[]):SaleAnimalLink {
 const kind=kindOf(input);
 if(!kind){if(hasSaleAnimalLink(input))throw new Error('販売対象の共通IDが不正です。');return {};}
 const rows=kind==='calf'?calves:cattle;
 const localId=clean(kind==='calf'?input.calfId:input.cattleId);
 if(!localId&&!hasSaleAnimalLink(input))return {};
 const candidates=rows.filter(row=>clean(row.id)===localId&&!row.deletedAt);
 const selected=hasSaleAnimalLink(input)?resolveSaleAnimal(input,rows,kind):candidates.length===1?candidates[0]:undefined;
 if(!selected&&!hasSaleAnimalLink(input)&&candidates.length===0)return {}; // historical/manual record, never invent a UID
 if(!selected||localId&&clean(selected.id)!==localId)throw new Error('選択した販売対象牛を台帳で確認できません。');
 const numbers=[selected.earTag,selected.identificationNumber,selected.calfNumber].map(clean).filter(Boolean);
 const name=clean(selected.name),birth=clean(selected.birthday||selected.birthDate).slice(0,10);
 if(clean(input.targetNumber)&&numbers.length&&!numbers.includes(clean(input.targetNumber))||
    clean(input.targetName)&&name&&name!=='耳標未装着'&&clean(input.targetName)!==name||
    clean(input.birthday)&&birth&&clean(input.birthday).slice(0,10)!==birth||
    kind==='calf'&&clean(input.calvingId)&&clean(input.calvingId)!==clean(selected.calvingId)){
  throw new Error('選択した販売対象牛の耳標・名号・生年月日が一致しません。');
 }
 // A legacy selected row can be saved as before, but never given a guessed UID.
 if(selected.animalUid===undefined&&!hasSaleAnimalLink(input))return {};
 const link:SaleAnimalLink={targetAnimalUid:selected.animalUid,targetAnimalSyncId:stableId(selected,kind),targetAnimalKind:kind};
 if(!resolveSaleAnimal({...input,...link},rows,kind))throw new Error('販売対象牛の共通IDを一意に確認できません。');
 return link;
}
export function retainSaleAnimalLink(current:Row,input:Row):SaleAnimalLink {
 if(!hasSaleAnimalLink(current)){
  if(hasSaleAnimalLink(input))throw new Error('既存販売記録の個体共通IDを自動変更できません。');
  return {};
 }
 if(!validSaleAnimalLink(current)||saleLinkKeys.some(k=>input[k]!==undefined&&current[k]!==input[k])||
 ['targetType','targetNumber','targetName','birthday','calvingId'].some(k=>clean(input[k])!==clean(current[k])))throw new Error('共通ID付きの販売記録の対象牛は変更できません。');
 return {targetAnimalUid:current.targetAnimalUid,targetAnimalSyncId:current.targetAnimalSyncId,targetAnimalKind:current.targetAnimalKind};
}
export function localizeSaleAnimal<T extends Row>(sale:T,calves:readonly Row[],cattle:readonly Row[]):T {
 if(!hasSaleAnimalLink(sale))return sale;
 const calf=resolveSaleAnimal(sale,calves,'calf'),cow=resolveSaleAnimal(sale,cattle,'cattle');
 return {...sale,calfId:calf?String(calf.id):'',cattleId:cow?String(cow.id):''};
}
export function portableSaleWire(row:Row):Record<string,unknown>{
 const {cloudSyncPending:_pending,cloudUpdatedAt:_revision,expectedSaleRevision:_expected,expectedSaleUpdatedAt:_local,...business}=row;
 const id=row.syncRecordId||`sale:${row.id}`;
 return {...business,id,syncRecordId:id,...(hasSaleAnimalLink(row)?{calfId:'',cattleId:'',motherCowId:''}:{})};
}
