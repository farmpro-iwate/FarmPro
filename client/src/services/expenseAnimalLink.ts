import {hasSaleAnimalLink,resolveSaleAnimal,bindNewSaleAnimal} from './saleAnimalLink';
import { sameAnimalUid } from './animalUidIdentity';
import { promotionSourceSyncId } from './animalPromotionIdentity';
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

/** A legacy expense's animalId belongs to the originating device. Preserve a
 * verified existing local selection; never use an incoming numeric key to
 * select an animal or assign a shared UID. The historical tag, name and all
 * financial/source fields remain unchanged when the selection is uncertain. */
export function localizeReceivedExpenseAnimal<T extends Row>(row:T,original:Row|undefined,calves:readonly Row[],cattle:readonly Row[],sales:readonly Row[]=[]):T{
 if(hasExpenseAnimalLink(row))return localizeExpenseAnimal(row,calves,cattle);
 const kind=row.animalType;
 if(kind!=='calf'&&kind!=='cattle')return row;
 if(row.animalId===undefined&&original?.animalId===undefined)return row;
 const text=(v:unknown)=>String(v??'').trim();
 const tag=text(row.animalEarTag);
 const ledger=kind==='calf'?calves:cattle;
 const candidates=ledger.filter(animal=>tag&&text(kind==='calf'?(animal.calfNumber||animal.earTag):animal.earTag)===tag);
 const animal=candidates.length===1?candidates[0]:undefined;
 const confirmed=Boolean(animal&&!animal.deletedAt&&original&&original.animalType===kind&&
  text(original.animalEarTag)===tag&&text(original.animalId)&&text(original.animalId)===text(animal.id));
 // A newly generated settlement expense can also be verified against its
 // cloud-confirmed sale and the unique local animal's tag, name and birth date.
 // No sender-local ID participates in this match.
 const saleMatches=sales.filter(sale=>text(sale.syncRecordId)===text(row.settlementSaleId));
 const sale=saleMatches.length===1?saleMatches[0]:undefined;
 const date=(v:unknown)=>text(v).slice(0,10);
 const settlementConfirmed=Boolean(!original&&animal&&!animal.deletedAt&&
  row.settlementExpenseKind==='created'&&text(row.settlementSaleId)&&
  sale&&!sale.deletedAt&&!sale.cloudSyncPending&&sale.cloudUpdatedAt&&sale.status==='販売済み'&&
  sale.targetType===(kind==='calf'?'子牛':'成牛')&&text(sale.targetNumber)===tag&&
  text(row.animalName)&&text(sale.targetName)===text(row.animalName)&&text(animal.name)===text(row.animalName)&&
  date(sale.birthday)&&date(sale.birthday)===date(animal.birthday||animal.birthDate));
 return {...row,animalId:confirmed||settlementConfirmed?text(animal?.id):undefined};
}

/** Whole-ledger matching for individual history and live (not frozen) costs.
 * 'uncertain' is not zero cost. The caller must show a review state, not
 * silently allocate or drop a potentially related expense. */
export function expenseAnimalMatchForLedger(
 row: Row, ledger: readonly Row[], kind: 'calf' | 'cattle',
 selectedId: string, selectedTag = '',
): 'match' | 'other' | 'uncertain' {
 if (row.animalType !== kind || row.deletedAt) return 'other';
 const text = (value: unknown) => String(value ?? '').trim();
 const numbers = (record: Row) => [record.earTag,record.identificationNumber,
   ...(kind === 'calf' ? [record.calfNumber,record.temporaryCalfNumber] : [])].map(text).filter(Boolean);
 const sameId = text(row.animalId) === text(selectedId) && !!text(selectedId);
 const targetRows = ledger.filter(animal => text(animal.id) === text(selectedId));
 const selected = targetRows.length === 1 ? targetRows[0] : undefined;
 const tag = text(row.animalEarTag);
 const sameTag = Boolean(tag && (selected ? numbers(selected).includes(tag) : tag === text(selectedTag)));
 if (hasExpenseAnimalLink(row)) {
   const bound = resolveSaleAnimal(saleShape(row), ledger, kind);
   if (bound) return selected && !selected.deletedAt && text(bound.id) === text(selectedId) ? 'match' : 'other';
   const samePortable = selected && (sameAnimalUid(row.animalUid, selected.animalUid) ||
     (row.animalSyncId && (kind === 'calf' ? promotionSourceSyncId(selected as any) : selected.syncId) === row.animalSyncId));
   return samePortable || sameTag || sameId ? 'uncertain' : 'other';
 }
 if (tag) {
   if (!sameTag) return 'other'; // a conflicting recorded tag defeats a numeric key
   // A local, never-synced record claiming a different local key is a
   // contradictory selection. Do not reinterpret it as a remote key.
   if (!row.cloudUpdatedAt && text(row.animalId) && !sameId) return 'uncertain';
   const matches = ledger.filter(animal => numbers(animal).includes(tag));
   if (!selected || selected.deletedAt || matches.length !== 1 || text(matches[0].id) !== text(selectedId)) return 'uncertain';
   if (text(row.animalName) && text(selected.name) && text(row.animalName) !== text(selected.name)) return 'uncertain';
   const date = text(row.paymentDate).slice(0,10), birth = text(selected.birthday || selected.birthDate).slice(0,10);
   if (date && birth && date < birth) return 'uncertain';
   return 'match';
 }
 if (!sameId) return 'other';
 if (!selected || selected.deletedAt || row.cloudUpdatedAt ||
     (text(row.animalName) && text(selected.name) && text(row.animalName) !== text(selected.name))) return 'uncertain';
 // A never-synchronized local/Free expense can retain its local selection.
 return 'match';
}
