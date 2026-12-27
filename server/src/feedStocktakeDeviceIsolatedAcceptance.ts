import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

// Separate acceptance branch only. Never run on production, or import live credentials.
const origin='https://farmpro-feed-stocktake-test-20261227.onrender.com';
const root='/tmp/farmpro-feed-stocktake-device-20261227';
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
const fixture={farmId:'farm-feed-stocktake-device-test',farmName:'飼料棚卸実機試験農場（架空）',name:'試験利用者',email:'feed-stocktake-test@example.invalid',role:'owner' as const,plan:'standard' as const};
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
  for(const [i,name,amount] of [[1,'試験用配合飼料',100],[2,'試験用乾草',80],[3,'未確認試験飼料',40]] as const){
   if(!masters.some(r=>r.id==='fixture-feed-'+i)) await syncMasterRecord('fixture-feed-'+i,{id:'fixture-feed-'+i,category:'feed',name,active:true,createdAt:now,updatedAt:now,cloudUpdatedAt:now},{createOnly:true});
   if(!inventory.some(r=>r.id==='feed-inventory:fixture-opening-'+i)) await syncFeedInventory('feed-inventory:fixture-opening-'+i,{id:'feed-inventory:fixture-opening-'+i,feedName:name,transactionDate:'2026-11-01',transactionType:'入庫',unit:'kg',quantity:String(amount),unitPrice:'50',totalPrice:String(amount*50),taxExcludedPrice:String(amount*50),createdAt:now,updatedAt:now});
  }
  if(!cattle.some(r=>r.id==='ear:9901')) await syncCattleRecord('ear:9901',{id:'ear:9901',earTag:'9901',name:'架空繁殖牛',birthday:'2021-01-01',stage:'繁殖牛',sex:'雌',animalUid:crypto.randomUUID()},{ifNoneMatch:'*'});
  if(!cattle.some(r=>r.id==='ear:9902')) await syncCattleRecord('ear:9902',{id:'ear:9902',earTag:'9902',name:'架空育成牛',birthday:'2025-01-01',stage:'育成牛',sex:'雌',animalUid:crypto.randomUUID()},{ifNoneMatch:'*'});
 });
 await fs.writeFile(path.join(root,'fixture-ready'),'ready');
}
if(!await authenticate(fixture.email,password))throw new Error('FEED_STOCKTAKE_FIXTURE_AUTH');
process.env.FARMPRO_QR_PILOT_FARM_ID=fixture.farmId;
process.env.FARMPRO_QR_PILOT_UNTIL=new Date(Date.now()+7*24*60*60*1000).toISOString();
console.log('FEED_STOCKTAKE_DEVICE_FIXTURE_READY: isolated synthetic Standard farm; no live integrations');
await import('./app');
