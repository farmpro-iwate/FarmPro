import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {runWithFarm} from './farmContext';
import {listMarketReferences,saveMarketReference,listMarketConfirmationSets,saveMarketConfirmationSet,type MarketReferenceValues,type MarketConfirmationProof} from './marketBenchmarkSyncStore';
const row:MarketReferenceValues={id:'maternal-market-average:v1:'+JSON.stringify(['2026-08-19','検証市場','雌']),market:'検証市場',date:'2026-08-19',sex:'雌',averageYen:700000,overallAverageYen:null,averageWeightKg:310,overallAverageWeightKg:null,taxBasis:'税込',source:''};
test('market sync: isolated farms, read-only, CAS, retry, validation and conflict retention',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'market-sync-'));const old=process.env.FARMPRO_DATA_DIR;process.env.FARMPRO_DATA_DIR=root;
 try{
  await runWithFarm('a',async()=>{
   assert.deepEqual(await listMarketReferences('a'),[]);assert.deepEqual(await fs.readdir(root),[]);
   const saved=await saveMarketReference('a',row,null);assert.equal(saved.revision,1);
   assert.deepEqual(await saveMarketReference('a',row,null),saved);
   const results=await Promise.allSettled([saveMarketReference('a',{...row,averageYen:710000},1),saveMarketReference('a',{...row,averageYen:720000},1)]);
   assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
   assert.equal(results.filter(r=>r.status==='rejected').length,1);
   const current=(await listMarketReferences('a'))[0];assert.equal(current.revision,2);
   await assert.rejects(saveMarketReference('a',row,1),/MARKET_CONFLICT/);
   await assert.rejects(saveMarketReference('a',{...row,confirmedSaleKeys:['local-key']},2),/MARKET_INVALID/);
   await assert.rejects(saveMarketReference('a',{...row,averageWeightKg:-3},2),/MARKET_INVALID/);
   await assert.rejects(listMarketReferences('b'),/MARKET_FARM_MISMATCH/);
   assert.deepEqual(await listMarketReferences('a'),[current]);
  });
  await runWithFarm('b',async()=>{assert.deepEqual(await listMarketReferences('b'),[]);await saveMarketReference('b',{...row,averageYen:900000},null);});
  const file=path.join(root,'farms','a','market-benchmark-sync.json');
  await fs.writeFile(file,'[{"bad":true}]');
  await runWithFarm('a',async()=>{await assert.rejects(listMarketReferences('a'),/MARKET_STORAGE/);await assert.rejects(saveMarketReference('a',row,null),/MARKET_STORAGE/);});
  assert.equal(await fs.readFile(file,'utf8'),'[{"bad":true}]');
 }finally{if(old===undefined)delete process.env.FARMPRO_DATA_DIR;else process.env.FARMPRO_DATA_DIR=old;await fs.rm(root,{recursive:true,force:true});}
});

test('portable confirmation v2: exact reference, CAS, revocation, v1 compatibility and farm isolation',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'market-confirm-v2-'));const old=process.env.FARMPRO_DATA_DIR;process.env.FARMPRO_DATA_DIR=root;
 const proof:MarketConfirmationProof={version:1,saleSyncId:'sale-shared-test',targetNumber:'1234',birthday:'2026-01-01',
   date:row.date,market:row.market,sex:row.sex,price:720000,taxBasis:'税込',averageYen:700000,overallAverageYen:null};
 try{
  await runWithFarm('a',async()=>{
   assert.deepEqual(await listMarketConfirmationSets('a'),[]);assert.deepEqual(await fs.readdir(root),[]);
   await saveMarketReference('a',row,null);
   const update={id:row.id,referenceRevision:1,expectedRevision:null,proofs:[proof]};
   await assert.rejects(()=>Promise.resolve().then(()=>saveMarketConfirmationSet('a',{...update,proofs:[{...proof,localId:'device-a'}]})),/MARKET_INVALID/);
   await assert.rejects(()=>Promise.resolve().then(()=>saveMarketConfirmationSet('a',{...update,proofs:[proof,proof]})),/MARKET_INVALID/);
   await assert.rejects(saveMarketConfirmationSet('a',{...update,proofs:[{...proof,averageYen:710000}]}),/MARKET_INVALID/);
   const first=await saveMarketConfirmationSet('a',update);
   assert.equal(first.revision,1);assert.deepEqual(first.proofs,[proof]);
   assert.deepEqual(await saveMarketConfirmationSet('a',update),first);
   const results=await Promise.allSettled([
     saveMarketConfirmationSet('a',{...update,expectedRevision:1,proofs:[]}),
     saveMarketConfirmationSet('a',{...update,expectedRevision:1,proofs:[{...proof,price:730000}]}),
   ]);
   assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
   assert.equal(results.filter(r=>r.status==='rejected').length,1);
   const current=(await listMarketConfirmationSets('a'))[0];
   const revoked=await saveMarketConfirmationSet('a',{...update,expectedRevision:current.revision,proofs:[]});
   assert.deepEqual(revoked.proofs,[]);
   await assert.rejects(saveMarketConfirmationSet('a',update),/MARKET_CONFLICT/);
   const reselected=await saveMarketConfirmationSet('a',{...update,expectedRevision:revoked.revision});
   assert.deepEqual(reselected.proofs,[proof]);
   assert.deepEqual(await listMarketReferences('a'),[{...row,revision:1}]);
   await saveMarketReference('a',{...row,averageYen:710000},1);
   assert.deepEqual(await listMarketConfirmationSets('a'),[{id:row.id,referenceRevision:2,revision:reselected.revision,proofs:[]}]);
   await saveMarketReference('a',row,2);
   assert.deepEqual(await listMarketConfirmationSets('a'),[{id:row.id,referenceRevision:3,revision:reselected.revision,proofs:[]}]);
   await assert.rejects(saveMarketConfirmationSet('a',{...update,expectedRevision:reselected.revision}),/MARKET_CONFLICT/);
   await assert.rejects(listMarketConfirmationSets('b'),/MARKET_FARM_MISMATCH/);
  });
  await runWithFarm('b',async()=>{
   await saveMarketReference('b',row,null);
   assert.deepEqual(await listMarketConfirmationSets('b'),[]);
   await assert.rejects(saveMarketConfirmationSet('a',{id:row.id,referenceRevision:3,expectedRevision:null,proofs:[proof]}),/MARKET_FARM_MISMATCH/);
  });
  const file=path.join(root,'farms','a','market-confirmation-sync-v2.json');
  await fs.writeFile(file,'[{"bad":true}]');
  await runWithFarm('a',async()=>{
   await assert.rejects(listMarketConfirmationSets('a'),/MARKET_STORAGE/);
   await assert.rejects(saveMarketConfirmationSet('a',{id:row.id,referenceRevision:3,expectedRevision:null,proofs:[]}),/MARKET_STORAGE/);
  });
  assert.equal(await fs.readFile(file,'utf8'),'[{"bad":true}]');
 }finally{if(old===undefined)delete process.env.FARMPRO_DATA_DIR;else process.env.FARMPRO_DATA_DIR=old;await fs.rm(root,{recursive:true,force:true});}
});
