import {describe,it,expect} from 'vitest';
import {bindExpenseAnimal,localizeExpenseAnimal,localizeReceivedExpenseAnimal,expenseWire,expenseMatchesAnimal,expenseSourceKey,expenseAnimalMatchForLedger} from './expenseAnimalLink';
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

it('does not import a legacy expense animal key from a different browser',()=>{
 const remote={id:'fixture-expense',animalType:'calf',animalId:'9',animalEarTag:'FIXTURE-A',animalName:'Historical name',amount:'1234',sourceId:'fixture-source'};
 const original={...remote,animalId:'5'};
 const ledger=[{id:9,calfNumber:'FIXTURE-B'},{id:5,calfNumber:'FIXTURE-A'}];
 expect(localizeReceivedExpenseAnimal(remote,original,ledger,[])).toEqual({...remote,animalId:'5'});
 expect(localizeReceivedExpenseAnimal(remote,undefined,ledger,[])).toEqual({...remote,animalId:undefined});
 expect(localizeReceivedExpenseAnimal(remote,{...original,animalId:'9'},ledger,[])).toEqual({...remote,animalId:undefined});
 expect(localizeReceivedExpenseAnimal(remote,original,[...ledger,{id:7,calfNumber:'FIXTURE-A'}],[])).toEqual({...remote,animalId:undefined});
 expect(localizeReceivedExpenseAnimal({...remote,animalEarTag:undefined},original,ledger,[])).toMatchObject({animalId:undefined,amount:'1234',sourceId:'fixture-source'});
 expect(localizeReceivedExpenseAnimal({...remote,animalType:'cattle'},original,[],[{id:5,earTag:'FIXTURE-A'}])).toMatchObject({animalId:undefined});
 expect(remote.animalId).toBe('9');
});
it('portable expense receives still resolve by the shared ID',()=>{
 const linked=bindExpenseAnimal(row,[calf],[]);
 expect(localizeReceivedExpenseAnimal(linked,undefined,[{...calf,id:99}],[]).animalId).toBe('99');
});

it('localizes newly created settlement expenses using a confirmed sale, never the sender ID',()=>{
 const remote={...row,animalId:'sender-key',settlementSaleId:'sale:fixture',settlementExpenseKind:'created',amount:'1234'};
 const local={...calf,id:99,birthday:'2025-01-01'};
 const sale={syncRecordId:'sale:fixture',targetType:'子牛',targetNumber:'6408',targetName:'Fixture',
  birthday:'2025-01-01',status:'販売済み',cloudUpdatedAt:'2026-01-01T00:00:00Z'};
 expect(localizeReceivedExpenseAnimal(remote,undefined,[local],[],[sale]).animalId).toBe('99');
 expect(localizeReceivedExpenseAnimal(remote,undefined,[local],[],[{...sale,birthday:'2025-02-01'}]).animalId).toBeUndefined();
 expect(localizeReceivedExpenseAnimal(remote,undefined,[local,{...local,id:100}],[],[sale]).animalId).toBeUndefined();
 expect(localizeReceivedExpenseAnimal(remote,undefined,[local],[],[sale,sale]).animalId).toBeUndefined();
 expect(localizeReceivedExpenseAnimal(remote,undefined,[local],[],[{...sale,cloudSyncPending:true}]).animalId).toBeUndefined();
 expect(localizeReceivedExpenseAnimal(remote,undefined,[local],[],[]).animalId).toBeUndefined();
 expect(remote.animalId).toBe('sender-key');
});

describe('whole-ledger expense history and live cost identity',()=>{
 const legacy={id:'expense-fixture',animalId:'14',animalType:'calf',animalEarTag:'0034',animalName:'検証子牛',amount:'6000',
   paymentDate:'2026-02-01',cloudUpdatedAt:'2026-02-02T00:00:00Z'};
 const actual={id:99,calfNumber:'0034',name:'検証子牛',birthday:'2026-01-01'};
 const reused={id:14,calfNumber:'0077',name:'別子牛',birthday:'2026-01-01'};
 it('does not allocate a historical expense to another calf occupying its sender ID',()=>{
  const ledger=[actual,reused];
  expect(expenseAnimalMatchForLedger(legacy,ledger,'calf','14','0077')).toBe('other');
  expect(expenseAnimalMatchForLedger(legacy,ledger,'calf','99','0034')).toBe('match');
  expect(legacy.animalId).toBe('14');
  expect(expenseAnimalMatchForLedger({...legacy,cloudUpdatedAt:undefined},ledger,'calf','99','0034')).toBe('uncertain');
 });
 it('holds duplicate numbers, renamed or chronologically impossible matches instead of declaring zero cost',()=>{
  expect(expenseAnimalMatchForLedger(legacy,[actual,{...actual,id:100}],'calf','99')).toBe('uncertain');
  expect(expenseAnimalMatchForLedger(legacy,[{...actual,name:'改名'}],'calf','99')).toBe('uncertain');
  expect(expenseAnimalMatchForLedger({...legacy,paymentDate:'2025-01-01'},[actual],'calf','99')).toBe('uncertain');
 });
 it('holds a synchronized numeric-key-only reference but retains a local-only selection',()=>{
  const record={...legacy,animalId:'99',animalEarTag:undefined};
  expect(expenseAnimalMatchForLedger(record,[actual],'calf','99')).toBe('uncertain');
  expect(expenseAnimalMatchForLedger({...record,cloudUpdatedAt:undefined},[actual],'calf','99')).toBe('match');
 });
 it('validates the full immutable identity against all ledger rows, not just the selected row',()=>{
  const linked=bindExpenseAnimal(row,[calf],[]);
  expect(expenseAnimalMatchForLedger(linked,[{...calf,id:99}],'calf','99')).toBe('match');
  expect(expenseAnimalMatchForLedger(linked,[calf,{...calf,id:99}],'calf','99')).toBe('uncertain');
  expect(expenseAnimalMatchForLedger(linked,[{...calf,animalUid:'22222222-2222-4222-8222-222222222222'}],'calf','14')).toBe('uncertain');
 });
});
