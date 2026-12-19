import { describe,it,expect } from 'vitest';
import { bindNewTreatmentAnimal,resolveTreatmentAnimalLink,retainTreatmentAnimalLink } from './treatmentAnimalLink';
const uid='aaaa1111-1111-4111-8111-111111111111';
const calf={id:22,animalUid:uid,syncRecordId:'manual-calf:source',calfNumber:'1234',name:'sample',birthday:'2026-01-01',managementStatus:'牛台帳へ移行済み'};
const cow={id:17,animalUid:uid,syncId:'idn:1234567890',sourceCalfSyncId:calf.syncRecordId,earTag:'1234',name:'sample',birthday:'2026-01-01'};
const link={targetAnimalUid:uid,targetAnimalSyncId:calf.syncRecordId,targetAnimalKind:'calf'};
describe('portable treatment animal link',()=>{
  it('preserves source before promotion and resolves verified destination after',()=>{
    expect(resolveTreatmentAnimalLink(link,{calves:[calf],cattle:[]})).toEqual({kind:'calf',animal:calf});
    expect(resolveTreatmentAnimalLink(link,{calves:[calf],cattle:[cow]})).toEqual({kind:'cattle',animal:cow});
  });
  it('never falls back to local number or labels when the binding conflicts',()=>{
    expect(resolveTreatmentAnimalLink({...link,targetCalfId:22,targetNumber:'1234'},{calves:[{...calf,animalUid:'bbbb2222-2222-4222-8222-222222222222'}],cattle:[]})).toBeNull();
    expect(resolveTreatmentAnimalLink(link,{calves:[calf],cattle:[{...cow,sourceCalfSyncId:'manual-calf:other'}]})).toBeNull();
    expect(resolveTreatmentAnimalLink(link,{calves:[calf,{...calf,id:23}],cattle:[cow]})).toBeNull();
  });
  it('explicit selection binds; ordinary legacy label does not; edits preserve original',()=>{
    const input={targetCalfId:'22',targetCalfNumber:'1234',targetNumber:'1234',targetName:'sample'};
    expect(bindNewTreatmentAnimal(input,{calves:[calf],cattle:[cow]})).toEqual(link);
    expect(bindNewTreatmentAnimal({targetNumber:'1234',targetName:'sample'},{calves:[calf],cattle:[cow]})).toEqual({});
    expect(retainTreatmentAnimalLink({...input,...link},input)).toEqual(link);
    expect(()=>retainTreatmentAnimalLink({...input,...link},{...input,targetName:'other'})).toThrow();
  });
});
