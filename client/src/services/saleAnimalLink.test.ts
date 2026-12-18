import {describe,it,expect} from 'vitest';
import {bindNewSaleAnimal,localizeSaleAnimal,portableSaleWire,retainSaleAnimalLink,resolveSaleAnimal} from './saleAnimalLink';
import {matchesCompletedCalfSale} from './soldCalfClassificationGuard';
const animalUid='11111111-1111-4111-8111-111111111111';
const calf={id:14,animalUid,syncRecordId:'manual-calf:one',calfNumber:'6408',birthday:'2026-02-06'};
const sale={targetType:'子牛',targetNumber:'6408',birthday:'2026-02-06',calfId:'14',status:'販売済み'};
const linked={...sale,...bindNewSaleAnimal(sale,[calf],[])};
describe('portable sale identity',()=>{
 it('uses common identity instead of a reused numeric ID',()=>{
  const unrelated={...calf,animalUid:'22222222-2222-4222-8222-222222222222',syncRecordId:'manual-calf:two'};
  expect(matchesCompletedCalfSale(unrelated,linked)).toBe(false);
  expect(matchesCompletedCalfSale({...calf,id:99},linked)).toBe(true);
  expect(localizeSaleAnimal(linked,[unrelated,{...calf,id:99}],[]).calfId).toBe('99');
  expect(portableSaleWire({...linked,id:'sale-a'}).calfId).toBe('');
 });
 it('does not guess if source identity collides or is missing',()=>{
  expect(resolveSaleAnimal(linked,[calf,{...calf,id:99}],'calf')).toBeUndefined();
  expect(localizeSaleAnimal(linked,[],[]).calfId).toBe('');
  expect(()=>retainSaleAnimalLink(linked,{...linked,targetNumber:'9999'})).toThrow();
 });
 it('does not invent a shared ID for a historical sale',()=>expect(bindNewSaleAnimal({...sale,calfId:''},[],[])).toEqual({}));
});
