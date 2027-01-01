import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

// Separate acceptance branch only. Never run on production, or import live credentials.
const origin='https://farmpro-feed-stocktake-test-20261227.onrender.com';
const root='/tmp/farmpro-feed-cost-device-20261227';
if(process.env.FARMPRO_FEED_STOCKTAKE_DEVICE_ACCEPTANCE!=='true' ||
 process.env.RENDER_EXTERNAL_URL!==origin || process.env.FARMPRO_ALLOWED_ORIGIN!==origin ||
 process.env.FARMPRO_DATA_DIR!==root || process.env.RENDER_GIT_BRANCH!=='test/feed-stocktake-device-isolated-20261227' ||
 process.env.NODE_ENV!=='production' ||
 Object.keys(process.env).some(k=>/^(STRIPE_|FARMPRO_STRIPE_|FARMPRO_QR_|FARMPRO_BANK_|FARMPRO_OPERATOR_|RESEND_|OPENAI_|LINE_LOGIN_|FARMPRO_LINE_|DATABASE_URL$|VAPID_|FARMPRO_PUSH_|SMTP_|SENDGRID_|MAILGUN_)/.test(k)&&!!process.env[k]))
  throw new Error('FEED_STOCKTAKE_DEVICE_ISOLATION_REQUIRED');
const password=process.env.FEED_STOCKTAKE_DEVICE_PASSWORD;
if(!password||password.length<20) throw new Error('FEED_STOCKTAKE_FIXTURE_PASSWORD_REQUIRED');
process.env.FARMPRO_AUTH_SECRET=crypto.randomBytes(48).toString('hex');
const {createUser,authenticate}=await import('./authStore');
const {runWithFarm}=await import('./farmContext');
const {syncMasterRecord,listSyncedMasterRecords}=await import('./masterRecordSyncStore');
const {syncFeedInventory,listSyncedFeedInventory}=await import('./feedInventorySyncStore');
const {syncCattleRecord,listSyncedCattleRecords}=await import('./cattleRecordSyncStore');
const {calculateMovingAverageCost}=await import('./feedingPairCost');
const fixture={farmId:'farm-feed-cost-device-test',farmName:'在庫原価実機試験農場（架空）',name:'試験利用者',email:'feed-cost-test@example.invalid',role:'owner' as const,plan:'standard' as const};
let users:unknown;
try {users=JSON.parse(await fs.readFile(path.join(root,'users.json'),'utf8'));}
catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT') throw e;}
if(users!==undefined&&(!Array.isArray(users)||users.length!==1||!users.some(u=>u.email===fixture.email&&u.farmId===fixture.farmId&&u.active===true&&u.role==='owner'&&u.plan==='standard')))throw new Error('FEED_STOCKTAKE_FIXTURE_MISMATCH');
if(users===undefined) await createUser({...fixture,password});
const ready=await fs.stat(path.join(root,'fixture-ready')).then(()=>true).catch(e=>{if(e.code==='ENOENT')return false;throw e;});
if(!ready){
 await runWithFarm(fixture.farmId,async()=>{
  const now=new Date().toISOString();
  const masters=await listSyncedMasterRecords();
  const inventory=await listSyncedFeedInventory();
  const cattle=await listSyncedCattleRecords();
  const fixtures=[
   {name:'原価試験・配合飼料',rows:[
    {date:'2026-12-01',kind:'入庫',amount:'100',unit:'kg',bag:'',price:'10000'},
    {date:'2026-12-02',kind:'調整',amount:'-20',unit:'kg',bag:'',price:''},
    {date:'2026-12-03',kind:'入庫',amount:'20',unit:'kg',bag:'',price:'4000'}
   ],expected:[100,12000,120]},
   {name:'原価試験・袋換算',rows:[
    {date:'2026-12-01',kind:'入庫',amount:'100',unit:'kg',bag:'',price:'10000'},
    {date:'2026-12-02',kind:'調整',amount:'-1',unit:'袋',bag:'20',price:''},
    {date:'2026-12-03',kind:'入庫',amount:'20',unit:'kg',bag:'',price:'4000'},
    {date:'2026-12-04',kind:'出庫',amount:'10',unit:'kg',bag:'',price:''}
   ],expected:[90,10800,120]}
  ];
  for(const [i,f] of fixtures.entries()){
   const masterId='fixture-feed-cost-'+i;
   if(!masters.some(r=>r.id===masterId)) await syncMasterRecord(masterId,{id:masterId,category:'feed',name:f.name,active:true,createdAt:now,updatedAt:now,cloudUpdatedAt:now},{createOnly:true});
   const source=f.rows.map(r=>({feedName:f.name,transactionDate:r.date,transactionType:r.kind,quantity:r.amount,unit:r.unit,bagWeightKg:r.bag,totalWeightKg:'',unitPrice:'',totalPrice:r.price,taxExcludedPrice:r.price,createdAt:now,updatedAt:now}));
   const cost=calculateMovingAverageCost(source,f.name,'kg');
   if(JSON.stringify([cost.quantityOnHand,cost.inventoryValue,cost.averageUnitCost])!==JSON.stringify(f.expected)) throw new Error('FEED_COST_FIXTURE_EXPECTATION_MISMATCH');
   for(const [j,r] of source.entries()){
    const id='feed-inventory:fixture-cost-'+i+'-'+j;
    if(!inventory.some(existing=>existing.id===id)) await syncFeedInventory(id,{id,...r},{ifNoneMatch:'*'});
   }
  }
  if(!cattle.some(r=>r.id==='ear:9901')) await syncCattleRecord('ear:9901',{id:'ear:9901',earTag:'9901',name:'架空繁殖牛',birthday:'2021-01-01',stage:'繁殖牛',sex:'雌',animalUid:crypto.randomUUID()},{ifNoneMatch:'*'});
  if(!cattle.some(r=>r.id==='ear:9902')) await syncCattleRecord('ear:9902',{id:'ear:9902',earTag:'9902',name:'架空育成牛',birthday:'2025-01-01',stage:'育成牛',sex:'雌',animalUid:crypto.randomUUID()},{ifNoneMatch:'*'});
 });
 await fs.writeFile(path.join(root,'fixture-ready'),'ready');
}
// Independent, idempotent fixtures for the cost-recovery acceptance cases.
const recoveryMarker=path.join(root,'valuation-recovery-v1-ready');
const recoveryReady=await fs.stat(recoveryMarker).then(()=>true).catch(e=>{if(e.code==='ENOENT')return false;throw e;});
if(!recoveryReady){
 await runWithFarm(fixture.farmId,async()=>{
  const now=new Date().toISOString();
  const masters=await listSyncedMasterRecords();
  const inventory=await listSyncedFeedInventory();
  const names=['原価再確定試験・通常出庫','原価再確定試験・給与連動','原価再確定試験・後日入庫'];
  for(const [i,name] of names.entries()){
   const masterId='fixture-valuation-recovery-'+i;
   const id='feed-inventory:fixture-valuation-recovery-'+i;
   if(masters.some(r=>r.id!==masterId&&r.name===name)||inventory.some(r=>r.id!==id&&r.feedName===name))throw new Error('VALUATION_RECOVERY_FIXTURE_COLLISION');
   if(!masters.some(r=>r.id===masterId))await syncMasterRecord(masterId,{id:masterId,category:'feed',name,active:true,createdAt:now,updatedAt:now,cloudUpdatedAt:now},{createOnly:true});
   const row={feedName:name,transactionDate:'2026-12-01',transactionType:'入庫',quantity:'10',unit:'kg',bagWeightKg:'',totalWeightKg:'',unitPrice:'',totalPrice:'1000',taxExcludedPrice:'1000',createdAt:now,updatedAt:now};
   const cost=calculateMovingAverageCost([row],name,'kg');
   if(JSON.stringify([cost.quantityOnHand,cost.inventoryValue,cost.averageUnitCost])!==JSON.stringify([10,1000,100]))throw new Error('VALUATION_RECOVERY_FIXTURE_EXPECTATION_MISMATCH');
   if(!inventory.some(r=>r.id===id))await syncFeedInventory(id,{id,...row},{ifNoneMatch:'*'});
  }
 });
 await fs.writeFile(recoveryMarker,'ready');
}
// New independent, pre-seeded case: the operator only corrects the historical receipt.
const farmerMarker=path.join(root,'farmer-workflow-v2-ready');
const farmerReady=await fs.stat(farmerMarker).then(()=>true).catch(e=>{if(e.code==='ENOENT')return false;throw e;});
if(!farmerReady){
 process.env.FARMPRO_LINKED_FEEDING_CREATION='true';
 const {syncFeedingPair,getFeedingPairSnapshot}=await import('./feedingPairSync');
 await runWithFarm(fixture.farmId,async()=>{
  const now=new Date().toISOString(),name='飼料管理見直し試験・給与連動';
  const masterId='fixture-farmer-workflow-v2',id='feed-inventory:fixture-farmer-workflow-v2';
  const feedingId='feeding:fixture-farmer-workflow-v2',outId='feed-inventory:feeding-inventory:fixture-farmer-workflow-v2';
  const masters=await listSyncedMasterRecords(),snapshot=await getFeedingPairSnapshot();
  if(masters.some(r=>r.id!==masterId&&r.name===name)||snapshot.inventory.some(r=>r.id!==id&&r.id!==outId&&r.feedName===name))
    throw new Error('FARMER_WORKFLOW_FIXTURE_COLLISION');
  if(!masters.some(r=>r.id===masterId))await syncMasterRecord(masterId,{id:masterId,category:'feed',name,active:true,createdAt:now,updatedAt:now,cloudUpdatedAt:now},{createOnly:true});
  const receipt={id,feedName:name,transactionDate:'2026-12-01',transactionType:'入庫',quantity:'10',unit:'kg',bagWeightKg:'',totalWeightKg:'',unitPrice:'110',totalPrice:'1100',taxRate:'10',taxExcludedPrice:'1000',taxAmount:'100',sourceType:'purchased',supplier:'架空仕入先',memo:'実機試験・数量と購入金額を訂正',createdAt:now,updatedAt:now};
  if(!snapshot.inventory.some(r=>r.id===id))await syncFeedInventory(id,receipt,{ifNoneMatch:'*'});
  const existing=snapshot.inventory.find(r=>r.id===outId),existingF=snapshot.feedings.find(r=>r.id===feedingId);
  if(Boolean(existing)!==Boolean(existingF))throw new Error('FARMER_WORKFLOW_FIXTURE_PAIR_MISMATCH');
  if(!existing){
   const pair=await syncFeedingPair({operation:'save',operationId:'fixture-farmer-workflow-v2-seed',feeding:{id:feedingId,feedingDate:'2026-12-02',feedName:name,amount:'12',unit:'kg',target:'架空牛群',purpose:'維持',createdAt:now,updatedAt:now},inventory:{id:outId},feedingRevision:null,inventoryRevision:null,expectedCost:{costUnit:'kg',usedQuantity:12,usedCost:0,averageUnitCost:0,valuationIssue:'stock-shortage'}});
   if(pair.inventory.quantity!=='12'||pair.inventory.costing?.valuationIssue!=='stock-shortage')throw new Error('FARMER_WORKFLOW_FIXTURE_EXPECTATION_MISMATCH');
  }
 });
 await fs.writeFile(farmerMarker,'ready');
}
// PR #1254: independent new-receipt scenarios; only synthetic data.
const historicalMarker=path.join(root,'historical-receipt-v3-ready');
const historicalReady=await fs.stat(historicalMarker).then(()=>true).catch(e=>{if(e.code==='ENOENT')return false;throw e;});
if(!historicalReady){
 process.env.FARMPRO_LINKED_FEEDING_CREATION='true';
 const {syncFeedingPair,getFeedingPairSnapshot}=await import('./feedingPairSync');
 await runWithFarm(fixture.farmId,async()=>{
  const names=['追加入庫試験・過去の納品書','追加入庫試験・後日の納品書','追加入庫試験・価格不明'];
  for(const [i,name] of names.entries()){
   const now=new Date().toISOString(),key='fixture-historical-receipt-v3-'+i;
   const id='feed-inventory:'+key,feedingId='feeding:'+key,outId='feed-inventory:feeding-inventory:'+key;
   const masters=await listSyncedMasterRecords(),snapshot=await getFeedingPairSnapshot();
   if(masters.some(r=>r.id!==key&&r.name===name)||snapshot.inventory.some(r=>r.id!==id&&r.id!==outId&&r.feedName===name))
    throw new Error('HISTORICAL_RECEIPT_FIXTURE_COLLISION');
   if(!masters.some(r=>r.id===key))await syncMasterRecord(key,{id:key,category:'feed',name,active:true,createdAt:now,updatedAt:now,cloudUpdatedAt:now},{createOnly:true});
   const row={id,feedName:name,transactionDate:'2026-12-01',transactionType:'入庫',quantity:'10',unit:'kg',bagWeightKg:'',totalWeightKg:'',unitPrice:'100',totalPrice:'1000',taxRate:'0',taxExcludedPrice:'1000',taxAmount:'0',sourceType:'purchased',supplier:'架空仕入先',memo:'新規追加入庫試験',createdAt:now,updatedAt:now};
   if(!snapshot.inventory.some(r=>r.id===id))await syncFeedInventory(id,row,{ifNoneMatch:'*'});
   const existing=snapshot.inventory.find(r=>r.id===outId),existingF=snapshot.feedings.find(r=>r.id===feedingId);
   if(Boolean(existing)!==Boolean(existingF))throw new Error('HISTORICAL_RECEIPT_FIXTURE_PAIR_MISMATCH');
   if(!existing){
    const pair=await syncFeedingPair({operation:'save',operationId:key+'-seed',feeding:{id:feedingId,feedingDate:'2026-12-02',feedName:name,amount:'12',unit:'kg',target:'架空牛群',purpose:'維持',createdAt:now,updatedAt:now},inventory:{id:outId},feedingRevision:null,inventoryRevision:null,expectedCost:{costUnit:'kg',usedQuantity:12,usedCost:0,averageUnitCost:0,valuationIssue:'stock-shortage'}});
    if(pair.inventory.quantity!=='12'||pair.inventory.costing?.valuationIssue!=='stock-shortage')throw new Error('HISTORICAL_RECEIPT_FIXTURE_EXPECTATION_MISMATCH');
   }
  }
 });
 await fs.writeFile(historicalMarker,'ready');
}
console.log('HISTORICAL_RECEIPT_1254_FIXTURES_READY');

// PR #1263: separate, idempotent historical stocktake cases, one per device.
// Deliberately omit legacy unit and transaction type on disk; the GET response
// must display the same defaults that the commit validator uses.
const stocktakeMarker=path.join(root,'stocktake-1263-ready');
const stocktakeReady=await fs.stat(stocktakeMarker).then(()=>true).catch(e=>{if(e.code==='ENOENT')return false;throw e;});
if(!stocktakeReady){
 const {readJson,writeJson}=await import('./jsonStore');
 const {inventoryFile}=await import('./feedingPairJournal');
 type InventoryRow=import('./feedInventorySyncStore').SyncedFeedInventoryRecord;
 await runWithFarm(fixture.farmId,async()=>{
  const names=['棚卸試験・PC','棚卸試験・iPhone','棚卸試験・Android'];
  const records=await readJson<InventoryRow[]>(inventoryFile,[]);
  const masters=await listSyncedMasterRecords();
  const now=new Date().toISOString();
  for(const [i,name] of names.entries()){
   const key='fixture-stocktake-1263-'+i;
   const id='feed-inventory:'+key;
   if(masters.some(r=>r.id!==key&&r.name===name)||records.some(r=>r.id!==id&&r.feedName===name))
    throw new Error('STOCKTAKE_1263_FIXTURE_COLLISION');
   if(!masters.some(r=>r.id===key))await syncMasterRecord(key,{id:key,category:'feed',name,active:true,createdAt:now,updatedAt:now,cloudUpdatedAt:now},{createOnly:true});
   if(!records.some(r=>r.id===id))records.push({id,feedName:name,transactionDate:'2026-11-01',quantity:'25',unitPrice:'100',totalPrice:'2500',createdAt:now,updatedAt:now,cloudUpdatedAt:now});
  }
  await writeJson(inventoryFile,records);
  const received=await listSyncedFeedInventory();
  for(const name of names){
   const rows=received.filter(r=>!r.deletedAt&&r.feedName===name);
   if(rows.length!==1||rows[0].unit!=='kg'||rows[0].transactionType!=='入庫'||rows[0].quantity!=='25')
    throw new Error('STOCKTAKE_1263_FIXTURE_EXPECTATION_MISMATCH');
  }
 });
 await fs.writeFile(stocktakeMarker,'ready');
}
console.log('STOCKTAKE_1263_DEVICE_FIXTURES_READY');

// PR #1265: independent device fixtures for mixed individual/group allocation.
// Each device uses a different feed, so confirmations cannot conflict.
const individualMarker=path.join(root,'stocktake-1265-individual-ready');
const individualReady=await fs.stat(individualMarker).then(()=>true).catch(e=>{if(e.code==='ENOENT')return false;throw e;});
if(!individualReady){
 await runWithFarm(fixture.farmId,async()=>{
  const now=new Date().toISOString();
  const masters=await listSyncedMasterRecords(),inventory=await listSyncedFeedInventory(),cattle=await listSyncedCattleRecords();
  for(const [i,name] of ['個体別棚卸試験・PC','個体別棚卸試験・iPhone','個体別棚卸試験・Android'].entries()){
   const key='fixture-stocktake-1265-individual-'+i,id='feed-inventory:'+key;
   if(masters.some(r=>r.id!==key&&r.name===name)||inventory.some(r=>r.id!==id&&r.feedName===name))throw new Error('STOCKTAKE_1265_FIXTURE_COLLISION');
   if(!masters.some(r=>r.id===key))await syncMasterRecord(key,{id:key,category:'feed',name,active:true,createdAt:now,updatedAt:now,cloudUpdatedAt:now},{createOnly:true});
   if(!inventory.some(r=>r.id===id))await syncFeedInventory(id,{id,feedName:name,transactionDate:'2026-12-01',transactionType:'入庫',quantity:'25',unit:'kg',unitPrice:'100',totalPrice:'2500',taxExcludedPrice:'2500',createdAt:now,updatedAt:now},{ifNoneMatch:'*'});
  }
  if(!cattle.some(r=>r.id==='ear:9903'))await syncCattleRecord('ear:9903',{id:'ear:9903',earTag:'9903',name:'架空繁殖牛B',birthday:'2022-01-01',stage:'繁殖牛',sex:'雌',animalUid:crypto.randomUUID()},{ifNoneMatch:'*'});
  const received=await listSyncedFeedInventory();
  for(const name of ['個体別棚卸試験・PC','個体別棚卸試験・iPhone','個体別棚卸試験・Android']){
   const rows=received.filter(r=>!r.deletedAt&&r.feedName===name);
   if(rows.length!==1||rows[0].unit!=='kg'||rows[0].transactionType!=='入庫'||rows[0].quantity!=='25')throw new Error('STOCKTAKE_1265_FIXTURE_EXPECTATION_MISMATCH');
  }
 });
 await fs.writeFile(individualMarker,'ready');
}
console.log('STOCKTAKE_1265_INDIVIDUAL_FIXTURES_READY');

if(!await authenticate(fixture.email,password))throw new Error('FEED_STOCKTAKE_FIXTURE_AUTH');
process.env.FARMPRO_QR_PILOT_FARM_ID=fixture.farmId;
process.env.FARMPRO_QR_PILOT_UNTIL=new Date(Date.now()+7*24*60*60*1000).toISOString();
console.log('FEED_STOCKTAKE_DEVICE_FIXTURE_READY: isolated synthetic Standard farm; no live integrations');
// Feature flag scoped to this guarded isolated runner only.
process.env.FARMPRO_LINKED_FEEDING_CREATION='true';
await import('./app');
