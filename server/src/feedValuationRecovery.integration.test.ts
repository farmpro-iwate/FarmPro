import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {runWithFarm} from './farmContext';
import {syncFeedInventory,listSyncedFeedInventory,commitFeedValuationRecovery} from './feedInventorySyncStore';
import {syncFeedingPair,getFeedingPairSnapshot} from './feedingPairSync';

test('linked shortage full quantity, correction preview conflict, and atomic paired recovery',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'farmpro-valuation-'));
 const oldRoot=process.env.FARMPRO_DATA_DIR, oldSwitch=process.env.FARMPRO_LINKED_FEEDING_CREATION;
 process.env.FARMPRO_DATA_DIR=root;process.env.FARMPRO_LINKED_FEEDING_CREATION='true';
 try{await runWithFarm('valuation-recovery-fixture',async()=>{
  const opening={id:'opening',feedName:'試験',transactionDate:'2026-12-01',transactionType:'入庫',quantity:'10',unit:'kg',totalPrice:'1000'};
  await syncFeedInventory(opening.id,opening);
  const request={operation:'save' as const,operationId:'outbound-1',feeding:{id:'feeding:f',feedingDate:'2026-12-02',feedName:'試験',amount:'12',unit:'kg'},inventory:{id:'feed-inventory:feeding-inventory:f'},feedingRevision:null,inventoryRevision:null,
    expectedCost:{costUnit:'kg',usedQuantity:12,usedCost:0,averageUnitCost:0,valuationIssue:'stock-shortage' as const}};
  const pair=await syncFeedingPair(request);
  assert.equal(pair.inventory.quantity,'12');assert.equal(pair.inventory.costing?.usedQuantity,12);
  assert.equal(pair.inventory.costing?.valuationIssue,'stock-shortage');assert.deepEqual(await syncFeedingPair(request),JSON.parse(JSON.stringify(pair)));
  const expected=async()=> (await listSyncedFeedInventory()).map(r=>({id:r.id,revision:r.cloudUpdatedAt!}));
  const recovery={feedName:'試験',unit:'kg',expected:await expected(),changes:[{id:pair.inventory.id,usedCost:1200,averageUnitCost:100}]};
  await assert.rejects(commitFeedValuationRecovery(recovery),/VALUATION_REVIEW_REQUIRED/);
  await syncFeedInventory(opening.id,{...opening,quantity:'20',totalPrice:'2000'});
  await assert.rejects(commitFeedValuationRecovery(recovery),/RECORD_REVISION_CONFLICT/);
  const fresh={...recovery,expected:await expected()};
  const result=await commitFeedValuationRecovery(fresh);
  assert.equal(result[0].costing?.usedCost,1200);assert.equal(result[0].costing?.valuationIssue,undefined);
  const snapshot=await getFeedingPairSnapshot(), linked=snapshot.inventory.find(r=>r.id===pair.inventory.id)!;
  assert.equal(snapshot.feedings[0].amount,'12');assert.equal(linked.quantity,'12');assert.equal(linked.pairOperation,snapshot.feedings[0].pairOperation);
  assert.notEqual(linked.pairOperation,pair.inventory.pairOperation);
  await assert.rejects(commitFeedValuationRecovery(fresh),/RECORD_REVISION_CONFLICT/);
  assert.equal((await listSyncedFeedInventory()).length,2);
 });}finally{if(oldRoot===undefined)delete process.env.FARMPRO_DATA_DIR;else process.env.FARMPRO_DATA_DIR=oldRoot;
 if(oldSwitch===undefined)delete process.env.FARMPRO_LINKED_FEEDING_CREATION;else process.env.FARMPRO_LINKED_FEEDING_CREATION=oldSwitch;
 await fs.rm(root,{recursive:true,force:true});}
});
