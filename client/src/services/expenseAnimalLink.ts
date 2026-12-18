import {hasSaleAnimalLink,resolveSaleAnimal,bindNewSaleAnimal} from './saleAnimalLink';
type Row=Record<string,any>;
function saleShape(row:Row):Row{return {targetType:row.animalType==='calf'?'子牛':row.animalType==='cattle'?'成牛':'その他',targetAnimalKind:row.animalUid!==undefined||row.animalSyncId!==undefined?row.animalType:undefined,targetAnimalUid:row.animalUid,targetAnimalSyncId:row.animalSyncId,targetNumber:row.animalEarTag,targetName:row.animalName,calfId:row.animalType==='calf'?row.animalId:undefined,cattleId:row.animalType==='cattle'?row.animalId:undefined};}
export const hasExpenseAnimalLink=(row:Row)=>hasSaleAnimalLink(saleShape(row));
export const sameExpenseAnimalLink=(a:Row,b:Row)=>a.animalUid===b.animalUid&&a.animalSyncId===b.animalSyncId&&a.animalType===b.animalType;
export function localizeExpenseAnimal<T extends Row>(row:T,calves:readonly Row[],cattle:readonly Row[]):T{
 if(!hasExpenseAnimalLink(row))return row;
 const kind=row.animalType;
 const animal=kind==='calf'||kind==='cattle'?resolveSaleAnimal(saleShape(row),kind==='calf'?calves:cattle,kind):undefined;
 return {...row,animalId:animal?String(animal.id):undefined};
}
export function bindExpenseAnimal<T extends Row>(row:T,calves:readonly Row[],cattle:readonly Row[]):T{
 if(!row.animalType||(!row.animalId&&!hasExpenseAnimalLink(row)))return row;
 const link=bindNewSaleAnimal(saleShape(row),calves,cattle);
 return link.targetAnimalUid?localizeExpenseAnimal({...row,animalUid:link.targetAnimalUid,animalSyncId:link.targetAnimalSyncId},calves,cattle):row;
}
export function retainExpenseAnimal<T extends Row>(old:Row,row:T,calves:readonly Row[],cattle:readonly Row[]):T{
 if(!hasExpenseAnimalLink(old)){
  if(hasExpenseAnimalLink(row))throw new Error('既存経費の共通IDは自動で変更できません。');
  return row;
 }
 if((row.animalUid!==undefined&&row.animalUid!==old.animalUid)||(row.animalSyncId!==undefined&&row.animalSyncId!==old.animalSyncId)||
    row.animalType!==old.animalType||String(row.animalEarTag??'')!==String(old.animalEarTag??'')||String(row.animalName??'')!==String(old.animalName??''))
 throw new Error('共通ID付き経費の対象牛は変更できません。');
 const result=localizeExpenseAnimal({...row,animalUid:old.animalUid,animalSyncId:old.animalSyncId},calves,cattle);
 if(row.animalId&&String(row.animalId)!==String(result.animalId))throw new Error('経費の対象牛を確認できません。');
 return result;
}
export function expenseWire<T extends Row>(row:T):T{
 const {expenseRetryOrigin:_origin,cloudSyncPending:_pending,cloudUpdatedAt:_rev,expectedExpenseRevision:_expected,expectedExpenseUpdatedAt:_updated,...rest}=row;
 if(hasExpenseAnimalLink(row))delete (rest as Row).animalId;
 return rest as unknown as T;
}
export function expenseMatchesAnimal(row:Row,animal:Row|undefined,kind:'calf'|'cattle',earTag:string):boolean{
 if(row.animalType!==kind)return false;
 if(hasExpenseAnimalLink(row))return !!animal&&!!resolveSaleAnimal(saleShape(row),[animal],kind);
 const norm=(v:unknown)=>String(v??'').trim().toLocaleLowerCase();
 const tag=norm(row.animalEarTag),requested=norm(earTag);
 // A conflicting tag always disproves numeric-ID equality. Legacy cloud IDs are never proof alone.
 if(tag&&requested)return tag===requested;
 return !row.cloudUpdatedAt&&!!animal&&!!row.animalId&&norm(row.animalId)===norm(animal.id);
}
export function expenseSourceKey(row:Row):string|undefined{
 const type=String(row.sourceType??'').trim(),id=String(row.sourceId??'').trim();
 if(!type||type==='manual'||!id)return undefined;
 return JSON.stringify(type==='feed-purchase'?[type,id]:[type,id,String(row.category??'').trim(),String(row.sourceDetail??'').trim()]);
}
