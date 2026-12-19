import { expect, it } from 'vitest';
import { matchQrLabelTarget, qrAnimalLabelTarget, qrLabelReturnPath } from './qrLabelTarget';
import type { QrPenManagementSnapshot } from '../services/qrPenManagementApi';
const calf={id:18,calfNumber:'2222',identificationNumber:'1234567890',name:'試験子牛',birthday:'2026-01-01',sex:'雌',syncRecordId:'manual-calf:test',animalUid:'test-uid'};
const candidate={...calf,kind:'calf' as const,id:'qra1_'+'a'.repeat(64),localId:18,earTag:'2222',syncId:'manual-calf:test',canPlace:true,active:true,fromPenId:null};
const sample:QrPenManagementSnapshot={session:{userId:'u',farmId:'f',token:'t',plan:'pro',role:'owner'},revision:0,pens:[],animals:[candidate],excludedCount:0};
it('uses the calf stable key and verified subject rather than a reusable local number',()=>{
  const target=qrAnimalLabelTarget('calf',calf)!;
  expect(matchQrLabelTarget(target,sample)).toBe(candidate.id);
  expect(qrLabelReturnPath(target)).toBe('/calves/18');
  expect(matchQrLabelTarget(target,{...sample,animals:[{...candidate,canPlace:false}]})).toBe('');
  expect(matchQrLabelTarget(target,{...sample,animals:[{...candidate,animalUid:'another'}]})).toBe('');
  expect(matchQrLabelTarget(target,{...sample,animals:[{...candidate,earTag:'1111'}]})).toBe('');
  expect(matchQrLabelTarget(target,{...sample,animals:[candidate,candidate]})).toBe('');
  expect(matchQrLabelTarget(qrAnimalLabelTarget('calf',{...calf,syncRecordId:undefined})!,sample)).toBe('');
});
