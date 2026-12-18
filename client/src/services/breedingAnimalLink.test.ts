import {describe,it,expect} from 'vitest';
import {bindNewBreedingAnimal,resolveBoundBreedingCow,retainBreedingAnimalLink} from './breedingAnimalLink';
import {planAnimalMatch} from '../utils/cattleBreedingPlans';
import {findEligibleHeiferForPromotion} from './breedingStagePromotion';
import type {Cattle} from '../types/cattle';
import type {Breeding} from '../types/breeding';
const uid='aaaa1111-1111-4111-8111-111111111111';
const cow={id:1,earTag:'1234',name:'同名',animalUid:uid,syncId:'idn:1234567890',sex:'雌',stage:'育成牛'} as Cattle & {syncId:string};
const input={cowEarTag:cow.earTag,cowName:cow.name};
const link={targetAnimalUid:uid,targetAnimalSyncId:cow.syncId,targetAnimalKind:'cattle'} as const;
const renamed={...cow,id:11,earTag:'5678',name:'変更後'};
const other={...cow,id:12,animalUid:'bbbb2222-2222-4222-8222-222222222222',syncId:'idn:1234567891'};
describe('portable breeding history',()=>{
  it('binds verified selection and never guesses a legacy identity',()=>{
    expect(bindNewBreedingAnimal(input,[cow],'1')).toEqual(link);
    expect(bindNewBreedingAnimal(input,[{...cow,animalUid:undefined}],'1')).toEqual({});
    expect(()=>bindNewBreedingAnimal(input,[cow],'99')).toThrow();
  });
  it('follows the original cow after tag/name/local ID changes, not the reused tag',()=>{
    const record={...input,...link,pregnancyResult:'受胎',pregnancyCheckDate:'2026-12-18'} as Breeding;
    expect(resolveBoundBreedingCow(record,[renamed,other])).toBe(renamed);
    expect(planAnimalMatch(record,renamed)).toBe('match');
    expect(planAnimalMatch(record,other)).toBe('other');
    expect(findEligibleHeiferForPromotion(record,[renamed,other])).toBe(renamed);
  });
  it('does not assign an ambiguous or missing source',()=>{
    expect(resolveBoundBreedingCow(link,[cow,{...other,animalUid:uid}])).toBeUndefined();
    expect(resolveBoundBreedingCow(link,[cow,{...other,syncId:cow.syncId}])).toBeUndefined();
    expect(resolveBoundBreedingCow(link,[other])).toBeUndefined();
    expect(()=>bindNewBreedingAnimal(input,[cow,{...cow,id:2}])).toThrow();
  });
  it('preserves bindings when an old client edits but rejects reassignment',()=>{
    expect(retainBreedingAnimalLink({...input,...link},input)).toEqual(link);
    expect(()=>retainBreedingAnimalLink({...input,...link},{...input,cowEarTag:'5678'})).toThrow();
    expect(()=>retainBreedingAnimalLink(input,{...input,...link})).toThrow();
  });
});
