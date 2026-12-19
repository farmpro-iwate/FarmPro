import { describe, expect, it } from 'vitest';
import { localizeReceivedLegacySale, resolveHistoryCalvingCow, resolveHistorySaleCalf, resolveHistorySaleCow, selectUniqueHistorySale } from './legacyHistoryAnimal';
const cow = {id:99,earTag:'0012',identificationNumber:'0000000012',name:'検証母牛',birthday:'2020-01-01'};
const collision = {id:14,earTag:'0013',name:'別牛',birthday:'2020-01-01'};
const calf = {id:42,calfNumber:'0034',name:'検証子牛',birthday:'2026-01-02',
  calvingId:'calving-fixture',recipientCowId:cow.earTag,recipientCowName:cow.name,
  geneticMotherCowId:collision.earTag,geneticMotherCowName:collision.name};
const sale={id:'fixture-sale',targetType:'子牛',targetNumber:calf.calfNumber,targetName:calf.name,
  birthday:calf.birthday,calfId:'14',cattleId:'14',motherCowId:'14',motherName:cow.name,calvingId:calf.calvingId,
  saleDate:'2026-11-01',salePrice:'123456',productionCostSnapshot:10000,profitSnapshot:113456};
describe('legacy historical animal identity',()=>{
 it('uses recorded calving ear tag, not a reused sender key, without changing history',()=>{
  const row={id:'fixture-calving',cowId:cow.earTag,cowName:cow.name,cattleId:'14',actualCalvingDate:'2026-01-02'};
  const saved=structuredClone(row);
  expect(resolveHistoryCalvingCow(row,[collision,cow])).toBe(cow);
  expect(resolveHistoryCalvingCow({...row,cowId:'14'},[collision,cow])).toBeUndefined();
  expect(resolveHistoryCalvingCow({...row,cowName:'別牛'},[collision,cow])).toBeUndefined();
  expect(resolveHistoryCalvingCow({...row,actualCalvingDate:'2019-01-01'},[cow])).toBeUndefined();
  expect(row).toEqual(saved);
 });
 it('does not resolve duplicate or deleted tag candidates even if their names differ',()=>{
  const row={cowId:cow.earTag,cowName:cow.name,cattleId:'99'};
  expect(resolveHistoryCalvingCow(row,[cow,{...cow,id:50,name:'別牛'}])).toBeUndefined();
  expect(resolveHistoryCalvingCow(row,[cow,{...cow,id:50,deletedAt:'2026-01-01'}])).toBeUndefined();
  expect(resolveHistoryCalvingCow(row,[{...cow,deletedAt:'2026-01-01'}])).toBeUndefined();
 });
 it('resolves a calf sale and ET recipient on a different local key; excludes the genetic mother',()=>{
  const otherCalf={...calf,id:14,calfNumber:'0077',name:'別子牛'};
  expect(resolveHistorySaleCalf(sale,[otherCalf,calf])).toBe(calf);
  expect(resolveHistorySaleCow(sale,[otherCalf,calf],[collision,cow])).toBe(cow);
  expect(resolveHistorySaleCow(sale,[{...calf,recipientCowId:'',motherCowId:''}],[collision,cow])).toBeUndefined();
 });
 it('does not fall back to birthday, name or mother if a recorded child tag conflicts',()=>{
  expect(resolveHistorySaleCalf({...sale,targetNumber:'0077',calvingId:''},[calf])).toBeUndefined();
  expect(resolveHistorySaleCalf({...sale,birthday:'2026-01-03'},[calf])).toBeUndefined();
  expect(resolveHistorySaleCow(sale,[calf,{...calf,id:14}],[cow])).toBeUndefined();
  expect(resolveHistorySaleCow({...sale,motherName:'別牛'},[calf],[cow,collision])).toBeUndefined();
 });
 it('allows a unique nonnumeric calving link plus exact birth date for an untagged calf',()=>{
  const untagged={...sale,targetNumber:'',targetName:'',calfId:'14'};
  expect(resolveHistorySaleCalf(untagged,[calf])).toBe(calf);
  expect(resolveHistorySaleCalf(untagged,[calf,{...calf,id:1}])).toBeUndefined();
  expect(resolveHistorySaleCalf({...untagged,calvingId:'14'},[{...calf,calvingId:'14'}])).toBeUndefined();
 });
 it('never copies a sender key on receipt; retains only verified current local aliases and every business field',()=>{
  const original={...sale,calfId:'42',cattleId:'99'};
  const before=structuredClone(sale);
  expect(localizeReceivedLegacySale(sale,undefined,[calf],[cow])).toEqual({...sale,calfId:'',cattleId:''});
  expect(localizeReceivedLegacySale(sale,original,[calf],[cow])).toEqual(original);
  expect(localizeReceivedLegacySale(sale,sale,[calf],[cow])).toEqual({...sale,calfId:'',cattleId:''});
  expect(sale).toEqual(before);
 });
 it('resolves an adult sale only to the named adult, not a similarly numbered calf',()=>{
  const adult={...sale,targetType:'成牛',targetNumber:cow.earTag,targetName:cow.name,birthday:cow.birthday};
  expect(resolveHistorySaleCow(adult,[{...calf,calfNumber:cow.earTag}],[collision,cow])).toBe(cow);
  expect(resolveHistorySaleCow({...adult,targetName:collision.name},[],[collision,cow])).toBeUndefined();
 });
 it('requires both common identity values and a unique recipient for a portable calf sale',()=>{
  const calfUid='11111111-1111-4111-8111-111111111111',cowUid='22222222-2222-4222-8222-222222222222';
  const recipient={...cow,animalUid:cowUid,syncId:'idn:fixture'};
  const child={...calf,animalUid:calfUid,syncRecordId:'manual-calf:fixture',recipientAnimalUid:cowUid,recipientAnimalSyncId:recipient.syncId};
  const portable={...sale,targetAnimalKind:'calf',targetAnimalUid:calfUid,targetAnimalSyncId:child.syncRecordId};
  expect(resolveHistorySaleCow(portable,[child],[recipient,collision])).toBe(recipient);
  expect(resolveHistorySaleCow(portable,[child],[recipient,{...recipient,id:7}])).toBeUndefined();
  expect(resolveHistorySaleCow(portable,[{...child,recipientAnimalUid:undefined}],[recipient])).toBeUndefined();
  expect(resolveHistorySaleCow({...portable,targetAnimalSyncId:'manual-calf:other'},[child],[recipient])).toBeUndefined();
 });
});

it('never uses the first sale or a reused calving key as a calf settlement identity',()=>{
 const sold={...sale,status:'販売済み'};
 expect(selectUniqueHistorySale(calf,[calf],[sold])).toEqual({sale:sold,held:false});
 expect(selectUniqueHistorySale(calf,[calf,{...calf,id:7}],[sold])).toEqual({sale:undefined,held:true});
 expect(selectUniqueHistorySale(calf,[calf],[sold,{...sold,id:'second-sale'}])).toEqual({sale:undefined,held:true});
 expect(selectUniqueHistorySale({...calf,managementStatus:'販売済み'},[calf],[])).toEqual({sale:undefined,held:true});
 expect(selectUniqueHistorySale(calf,[calf],[{...sold,targetNumber:'0077'}])).toEqual({sale:undefined,held:false});
 expect(selectUniqueHistorySale(calf,[calf],null)).toEqual({sale:undefined,held:true});
});
