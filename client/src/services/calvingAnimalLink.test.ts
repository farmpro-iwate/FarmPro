import {expect,it} from 'vitest';
import {bindCalvingMother,resolveCalvingMother,resolveCalvingChild,portableCalvingWire,localizeCalving,retainCalvingLinks,comparableCalvingLinks} from './calvingAnimalLink';
const uid='aaaa1111-1111-4111-8111-111111111111',childUid='bbbb2222-2222-4222-8222-222222222222';
const mother={id:8,earTag:'1234',name:'同名',animalUid:uid,syncId:'idn:1234567890'};
const original={id:'birth-1',cowId:mother.earTag,cowName:mother.name,cattleId:'8',...bindCalvingMother({cowId:mother.earTag,cowName:mother.name,cattleId:'8'},[mother]),registeredToCalfLedger:true,calfId:'4',calfAnimalUid:childUid,calfSyncRecordId:'calving:birth-1'};
const calf={id:4,calvingId:original.id,animalUid:childUid,syncRecordId:'calving:birth-1'};
it('rebases device-local IDs only from both portable identifiers',()=>{
  const changed={...mother,id:99,earTag:'5678',name:'変更後'};
  const wrong={...mother,animalUid:childUid,syncId:'idn:9999999999'};
  const moved={...calf,id:77};
  const other={...calf,calvingId:'other',animalUid:uid,syncRecordId:'calving:other'};
  expect(resolveCalvingMother(original,[wrong,changed])).toBe(changed);
  expect(resolveCalvingChild(original,[other,moved])).toBe(moved);
  expect(portableCalvingWire(original)).toMatchObject({cattleId:'',calfId:''});
  expect(localizeCalving(portableCalvingWire(original),[wrong,changed],[other,moved])).toMatchObject({cattleId:'99',calfId:'77'});
  expect(resolveCalvingChild(original,[other])).toBeUndefined();
  expect(resolveCalvingChild(original,[moved,{...moved,id:88}])).toBeUndefined();
});
it('never uses a legacy local calf ID by itself',()=>{
  expect(resolveCalvingChild({id:'birth-1',calfId:'4'},[{id:4,calvingId:'other'}])).toBeUndefined();
  expect(resolveCalvingChild({id:'birth-1',calfId:'4'},[{id:99,calvingId:'birth-1'}])?.id).toBe(99);
});
it('preserves binding on ordinary edits and refuses changed links',()=>{
  expect(()=>retainCalvingLinks(original,{...original,cowId:'other'})).toThrow();
  expect(()=>retainCalvingLinks(original,{...original,calfAnimalUid:uid})).toThrow();
  expect(comparableCalvingLinks(original,{...original,calfAnimalUid:uid})).toBe(false);
  expect(comparableCalvingLinks(original,{...original,calfId:'99'})).toBe(true);
});
