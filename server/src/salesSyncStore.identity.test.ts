import {before,after} from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {runWithFarm} from './farmContext';
import {writeJson} from './jsonStore';
import {registerConfirmedSettlement} from './settlementRegistration';
import {getCloudSettlement} from './settlementSyncStore';
import test from 'node:test';
import assert from 'node:assert/strict';
import { sameSaleAnimal, syncSale, listSyncedSales, type SyncedSaleRecord } from './salesSyncStore';

const sale = (fields: Partial<SyncedSaleRecord> = {}): SyncedSaleRecord => ({
  id: 'sale-a',
  targetType: '子牛',
  status: '販売済み',
  targetNumber: '5755',
  birthday: '2026-01-16',
  calfId: '14',
  ...fields,
});

test('reused local calf ID cannot identify another child with a different ear tag and birth date', () => {
  assert.equal(sameSaleAnimal(sale(), sale({
    id: 'sale-b', calfId: '14', targetNumber: 'TEMP-calving-nov11', birthday: '2026-11-11',
  })), false);
});

test('matching calves with different local IDs retain duplicate protection when ear tag and birth date match', () => {
  assert.equal(sameSaleAnimal(sale(), sale({ id: 'sale-b', calfId: '2' })), true);
});

test('different ear tags cannot be merged even with a shared calving ID', () => {
  assert.equal(sameSaleAnimal(sale({ calvingId: 'calving-shared' }),
    sale({ id: 'sale-b', calfId: '14', calvingId: 'calving-shared', targetNumber: '5754' })), false);
});

test('matching numeric IDs without a stable child label or birth evidence do not prove identity', () => {
  assert.equal(sameSaleAnimal(sale({ targetNumber: '', birthday: '' }),
    sale({ id: 'sale-b', targetNumber: '', birthday: '' })), false);
});

test('the same ear tag with a conflicting birth date is not enough', () => {
  assert.equal(sameSaleAnimal(sale(),
    sale({ id: 'sale-b', birthday: '2026-11-11' })), false);
});

test('a consistent calving ID and matching calf label can identify a child when birth date is missing', () => {
  assert.equal(sameSaleAnimal(sale({ birthday: '', calvingId: 'calving-1' }),
    sale({ id: 'sale-b', calfId: '2', birthday: '', calvingId: 'calving-1' })), true);
});

test('unrelated targets are never compared as two calves', () => {
  assert.equal(sameSaleAnimal(sale(),
    sale({ id: 'sale-b', targetType: '成牛' })), false);
});

test('portable sale duplicate remains detectable after local ID or label changes',()=>{
 const bound=sale({targetAnimalUid:'11111111-1111-4111-8111-111111111111',targetAnimalSyncId:'manual-calf:one',targetAnimalKind:'calf'});
 assert.equal(sameSaleAnimal(bound,{...bound,id:'another',calfId:'99',targetNumber:'9999'}),true);
 assert.equal(sameSaleAnimal(bound,{...bound,targetAnimalUid:'22222222-2222-4222-8222-222222222222',targetAnimalSyncId:'manual-calf:two'}),false);
});

const oldDir=process.env.FARMPRO_DATA_DIR;
let tempDir='';
before(async()=>{tempDir=await fs.mkdtemp(path.join(os.tmpdir(),'farmpro-sale-conflict-'));process.env.FARMPRO_DATA_DIR=tempDir;});
after(async()=>{if(oldDir===undefined)delete process.env.FARMPRO_DATA_DIR;else process.env.FARMPRO_DATA_DIR=oldDir;await fs.rm(tempDir,{recursive:true,force:true});});
const uid='11111111-1111-4111-8111-111111111111';
const input=sale({id:'sale:portable',targetAnimalUid:uid,targetAnimalSyncId:'manual-calf:one',targetAnimalKind:'calf',targetName:'Fixture',saleDate:'2026-11-18',salePrice:'850000',saleWeight:'330'});
async function seed(){await writeJson('calves-sync.json',[{id:'manual-calf:one',animalUid:uid,calfNumber:'5755',birthday:'2026-01-16'}]);}
test('cloud validates source in the same farm and stores no device-local animal IDs',async()=>{
 await runWithFarm('sale-fixture-a',async()=>{
  await seed();
  const original=await syncSale(input.id,input,{ifNoneMatch:'*'});
  assert.equal(original.calfId,'');
  assert.equal(original.targetAnimalUid,uid);
  await assert.rejects(syncSale('sale:duplicate',{...input,id:'sale:duplicate',calfId:'99'},{ifNoneMatch:'*'}),/SALE_ANIMAL_DUPLICATE/);
  const replay=await syncSale(input.id,input,{ifNoneMatch:'*'});
  assert.equal(replay.cloudUpdatedAt,original.cloudUpdatedAt);
  const newer=await syncSale(input.id,{...input,memo:'new'},{ifMatch:JSON.stringify(original.cloudUpdatedAt)});
  await assert.rejects(syncSale(input.id,{...input,memo:'old'},{ifMatch:JSON.stringify(original.cloudUpdatedAt)}),/SALE_SYNC_CONFLICT/);
  assert.equal((await listSyncedSales())[0].memo,'new');
  await syncSale(input.id,{id:input.id,deletedAt:'2026-12-18T00:00:00.000Z'},{ifMatch:JSON.stringify(newer.cloudUpdatedAt)});
  await assert.rejects(syncSale(input.id,input,{ifMatch:JSON.stringify(newer.cloudUpdatedAt)}),/SALE_DELETED/);
 });
 await runWithFarm('sale-other-farm',async()=>{
  await assert.rejects(syncSale(input.id,input,{ifNoneMatch:'*'}),/TREATMENT_ANIMAL_SOURCE_PENDING/);
  assert.equal((await listSyncedSales()).length,0);
 });
});
test('settlement preserves portable identity and rejects stale revision and changes to fixed sale figures',async()=>{
 await runWithFarm('sale-fixture-settlement',async()=>{
  await seed();
  const saved=await syncSale(input.id,input,{ifNoneMatch:'*'});
  const confirmation={confirmed:true,expectedSale:{...saved},grossYen:850000,adjustmentYen:0,
   deductions:[{label:'手数料',amountYen:1000}],
   bundle:{settlement:{saleId:input.id,settlementNumber:'fixture-01',expectedNetYen:849000,expenseIds:['expense:fixture'],linkedExpenseIds:[]},
    expenses:[{id:'expense:fixture',paymentDate:'2026-11-18',category:'手数料',description:'手数料',vendor:'Fixture market',amount:'1000',target:'5755'}]}};
  await assert.rejects(registerConfirmedSettlement({...confirmation,expectedSale:{...saved,cloudUpdatedAt:'old'}}),/販売記録/);
  await registerConfirmedSettlement(confirmation);
  const settled=await getCloudSettlement(input.id);
  assert.equal(settled?.settlement.saleIdentity?.targetAnimalUid,uid);
  assert.equal(settled?.expenses[0].animalUid,uid);
  assert.equal(settled?.expenses[0].animalId,undefined);
  await assert.rejects(syncSale(input.id,{...saved,saleWeight:'350'},{ifMatch:JSON.stringify(saved.cloudUpdatedAt)}),/SETTLED_SALE_IMMUTABLE/);
 });
});
