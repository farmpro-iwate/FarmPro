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
if(!await authenticate(fixture.email,password))throw new Error('FEED_STOCKTAKE_FIXTURE_AUTH');
process.env.FARMPRO_QR_PILOT_FARM_ID=fixture.farmId;
process.env.FARMPRO_QR_PILOT_UNTIL=new Date(Date.now()+7*24*60*60*1000).toISOString();
console.log('FEED_STOCKTAKE_DEVICE_FIXTURE_READY: isolated synthetic Standard farm; no live integrations');
// Feature flag scoped to this guarded isolated runner only.
process.env.FARMPRO_LINKED_FEEDING_CREATION='true';
await import('./app');
