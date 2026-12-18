import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';import os from 'node:os';import path from 'node:path';
import {runWithFarm} from './farmContext';import {writeJson} from './jsonStore';
import {syncExpense,listSyncedExpenses} from './expenseSyncStore';
const old=process.env.FARMPRO_DATA_DIR;let dir='';
before(async()=>{dir=await fs.mkdtemp(path.join(os.tmpdir(),'farmpro-expense-revision-'));process.env.FARMPRO_DATA_DIR=dir;});
after(async()=>{if(old===undefined)delete process.env.FARMPRO_DATA_DIR;else process.env.FARMPRO_DATA_DIR=old;await fs.rm(dir,{recursive:true,force:true});});
const input={id:'expense:one',category:'診療費',amount:'10000',sourceType:'treatment',sourceId:'fixture',paymentDate:'2026-12-01',createdAt:'2026-12-01T00:00:00.000Z',updatedAt:'2026-12-01T00:00:00.000Z'};
test('read preserves revision and rejects stale saves and deletion',async()=>runWithFarm('expense-revision-fixture',async()=>{
 const first=await syncExpense(input.id,input,{createOnly:true});
 assert.equal((await listSyncedExpenses())[0].cloudUpdatedAt,first.cloudUpdatedAt);
 const options={ifMatch:JSON.stringify(first.cloudUpdatedAt)};
 const outcomes=await Promise.allSettled([syncExpense(input.id,{...input,amount:'12000'},options),syncExpense(input.id,{...input,amount:'9000'},options)]);
 assert.equal(outcomes.filter(x=>x.status==='fulfilled').length,1);
 const [current]=await listSyncedExpenses();
 await assert.rejects(syncExpense(input.id,{id:input.id,deletedAt:'2026-12-18'},options),/EXPENSE_SYNC_CONFLICT/);
 await syncExpense(input.id,{id:input.id,deletedAt:'2026-12-18'},{ifMatch:JSON.stringify(current.cloudUpdatedAt)});
 await assert.rejects(syncExpense(input.id,input),/EXPENSE_SYNC_DELETED/);
}));
test('even an old unconditional client cannot duplicate a generated expense',async()=>runWithFarm('expense-source-fixture',async()=>{
 await syncExpense(input.id,input);
 await assert.rejects(syncExpense('expense:two',{...input,id:'expense:two'}),/EXPENSE_SYNC_SOURCE_EXISTS/);
 assert.equal((await listSyncedExpenses()).length,1);
}));
test('common animal binding requires matching same-farm ledger and strips local pointer',async()=>{
 const uid='11111111-1111-4111-8111-111111111111';
 const bound={...input,animalType:'calf' as const,animalUid:uid,animalSyncId:'manual-calf:one',animalId:'12',animalEarTag:'FIXTURE'};
 await runWithFarm('expense-animal-fixture',async()=>{
   await writeJson('calves-sync.json',[{id:'manual-calf:one',animalUid:uid,calfNumber:'FIXTURE'}]);
   const first=await syncExpense(input.id,bound,{createOnly:true});
   assert.equal(first.animalId,undefined);assert.equal(first.animalUid,uid);
   await assert.rejects(syncExpense(input.id,{...bound,animalUid:'22222222-2222-4222-8222-222222222222'},{ifMatch:JSON.stringify(first.cloudUpdatedAt)}),/TREATMENT_ANIMAL_LINK_CONFLICT/);
 });
 await runWithFarm('expense-other-farm',async()=>await assert.rejects(syncExpense(input.id,bound,{createOnly:true}),/TREATMENT_ANIMAL_SOURCE_PENDING/));
});
test('legacy read is stable and does not change file bytes',async()=>runWithFarm('expense-legacy-fixture',async()=>{
 await writeJson('expenses-sync.json',[{id:'legacy',amount:'0'}]);
 const file=path.join(dir,'farms','expense-legacy-fixture','expenses-sync.json');
 const bytes=await fs.readFile(file,'utf8');assert.deepEqual(await listSyncedExpenses(),await listSyncedExpenses());assert.equal(await fs.readFile(file,'utf8'),bytes);
}));

test('linking an existing expense to a confirmed settlement advances the read revision once',async()=>runWithFarm('expense-settlement-projection-fixture',async()=>{
 const first=await syncExpense(input.id,input,{createOnly:true});
 await writeJson('settlement-sync.json',[{settlement:{saleId:'sale:fixture',settlementNumber:'1',schemaVersion:1,expenseIds:[],linkedExpenseIds:[input.id],createdAt:first.cloudUpdatedAt},expenses:[]}]);
 const [linked]=await listSyncedExpenses();
 assert.equal(linked.settlementExpenseKind,'linked');
 assert.ok(Date.parse(linked.cloudUpdatedAt!)>Date.parse(first.cloudUpdatedAt!));
 assert.deepEqual(await listSyncedExpenses(),[linked]);
 await assert.rejects(syncExpense(input.id,{...input,amount:'1'},{ifMatch:JSON.stringify(linked.cloudUpdatedAt)}),/SETTLEMENT_EXPENSE_IMMUTABLE/);
}));
