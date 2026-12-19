import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {runWithFarm} from './farmContext';
import {listMarketReferences,saveMarketReference,type MarketReferenceValues} from './marketBenchmarkSyncStore';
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
