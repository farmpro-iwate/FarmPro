import assert from 'node:assert/strict';
import { after,before,test } from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {runWithFarm} from './farmContext';
import {syncCalf} from './calfSyncStore';
import {syncTreatment,listSyncedTreatments} from './treatmentSyncStore';
const previous=process.env.FARMPRO_DATA_DIR;let root:string;
before(async()=>{root=await fs.mkdtemp(path.join(os.tmpdir(),'farmpro-treatment-link-'));process.env.FARMPRO_DATA_DIR=root});
after(async()=>{if(previous===undefined)delete process.env.FARMPRO_DATA_DIR;else process.env.FARMPRO_DATA_DIR=previous;await fs.rm(root,{recursive:true,force:true})});
const uid='aaaa1111-1111-4111-8111-111111111111';
const calf={id:'manual-calf:source',animalUid:uid,calfNumber:'1234',name:'sample',birthday:'2026-01-01'};
const treatment={id:'treatment:source',targetNumber:'1234',targetName:'sample',recordType:'投薬',
  targetAnimalUid:uid,targetAnimalSyncId:calf.id,targetAnimalKind:'calf' as const};
test('only verified source in this farm accepts new treatment; preserve original binding on legacy edits',async()=>{
  await runWithFarm('treatment-link-other',()=>syncCalf(calf.id,calf,{ifNoneMatch:'*'}));
  await runWithFarm('treatment-link-main',async()=>{
    await assert.rejects(syncTreatment(treatment.id,treatment,{ifNoneMatch:'*'}),/TREATMENT_ANIMAL_SOURCE_PENDING/);
    await syncCalf(calf.id,calf,{ifNoneMatch:'*'});
    await assert.rejects(syncTreatment(treatment.id,{...treatment,targetAnimalSyncId:'manual-calf:wrong'},{ifNoneMatch:'*'}),/TREATMENT_ANIMAL_LINK_CONFLICT/);
    const saved=await syncTreatment(treatment.id,treatment,{ifNoneMatch:'*'});
    const {targetAnimalUid:_uid,targetAnimalSyncId:_id,targetAnimalKind:_kind,...oldClient}=saved;
    const edited=await syncTreatment(treatment.id,{...oldClient,note:'legacy edit'},{ifMatch:JSON.stringify(saved.cloudUpdatedAt)});
    assert.equal(edited.targetAnimalUid,uid);
    assert.equal(edited.targetAnimalSyncId,calf.id);
    const before=await listSyncedTreatments();
    await assert.rejects(syncTreatment(treatment.id,{...edited,targetName:'other'},{ifMatch:JSON.stringify(edited.cloudUpdatedAt)}),/TREATMENT_ANIMAL_LINK_CONFLICT/);
    await assert.rejects(syncTreatment(treatment.id,{...edited,targetAnimalUid:'bbbb2222-2222-4222-8222-222222222222'},{ifMatch:JSON.stringify(edited.cloudUpdatedAt)}),/TREATMENT_ANIMAL_LINK_CONFLICT/);
    assert.deepEqual(await listSyncedTreatments(),before);
  });
});
