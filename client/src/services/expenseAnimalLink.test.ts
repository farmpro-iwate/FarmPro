import {describe,it,expect} from 'vitest';
import {bindExpenseAnimal,localizeExpenseAnimal,expenseWire,expenseMatchesAnimal,expenseSourceKey} from './expenseAnimalLink';
const uid='11111111-1111-4111-8111-111111111111';
const calf={id:14,animalUid:uid,syncRecordId:'manual-calf:one',calfNumber:'6408',name:'Fixture'};
const row={id:'expense:one',animalType:'calf',animalId:'14',animalEarTag:'6408',animalName:'Fixture'};
describe('portable expense target',()=>{
 it('uses common ID and refuses reused device-local number',()=>{
 const linked=bindExpenseAnimal(row,[calf],[]);
 const other={...calf,animalUid:'22222222-2222-4222-8222-222222222222',syncRecordId:'manual-calf:other'};
 expect(expenseMatchesAnimal(linked,other,'calf','6408')).toBe(false);
 expect(expenseMatchesAnimal(linked,{...calf,id:99},'calf','RENAMED')).toBe(true);
 expect(localizeExpenseAnimal(linked,[other,{...calf,id:99}],[]).animalId).toBe('99');
 expect(expenseWire(linked)).not.toHaveProperty('animalId');
 });
 it('conflicting tag overrides legacy local ID and distinct fee categories remain distinct',()=>{
 expect(expenseMatchesAnimal({...row,animalEarTag:'OTHER'},calf,'calf','6408')).toBe(false);
 expect(expenseSourceKey({sourceType:'treatment',sourceId:'one',category:'診療費'})).not.toBe(expenseSourceKey({sourceType:'treatment',sourceId:'one',category:'医薬品費'}));
 });
});
