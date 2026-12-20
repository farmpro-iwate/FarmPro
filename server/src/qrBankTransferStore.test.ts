import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runWithFarm } from './farmContext';
import { applyForQrBank, cancelPendingQrBank, confirmQrBankPayment, getOwnQrBankApplication,
  isActiveQrBankContract, listQrBankApplications } from './qrBankTransferStore';
import { allowsQrManagement } from './qrManagementAccess';
import { recordVerifiedQrSubscription, QR_CONTRACT_FILE } from './qrContractLedger';
import type { AuthUser } from './authStore';
import type { VerifiedQrSubscription } from './qrStripeSubscriptionVerification';
import type { QrSubscriptionUpdate } from './qrSubscriptionLifecycle';

const envKeys=['FARMPRO_DATA_DIR','FARMPRO_BANK_TRANSFER_DUE_DAYS','FARMPRO_QR_ADDON_ACCESS_ENABLED',
  'FARMPRO_QR_PILOT_FARM_ID','FARMPRO_QR_PILOT_UNTIL'];
const saved=Object.fromEntries(envKeys.map(key=>[key,process.env[key]]));
let root='';
const at=new Date('2026-12-20T01:00:00.000Z');
const actor=(farmId:string):AuthUser=>({id:'11111111-1111-4111-8111-111111111111',farmId,
  farmName:'隔離農場',name:'テスト',email:'test@example.invalid',role:'owner',active:true,plan:'standard'});
const within=<T>(a:AuthUser,f:()=>T)=>runWithFarm(a.farmId,f);
const file=(a:AuthUser)=>path.join(root,'farms',a.farmId,QR_CONTRACT_FILE);
const read=async(a:AuthUser)=>JSON.parse(await fs.readFile(file(a),'utf8'));
before(async()=>{
  root=await fs.mkdtemp(path.join(os.tmpdir(),'qr-bank-store-'));
  process.env.FARMPRO_DATA_DIR=root;
  process.env.FARMPRO_BANK_TRANSFER_DUE_DAYS='7';
  process.env.FARMPRO_QR_ADDON_ACCESS_ENABLED='true';
  delete process.env.FARMPRO_QR_PILOT_FARM_ID;delete process.env.FARMPRO_QR_PILOT_UNTIL;
});
after(async()=>{
  for(const key of envKeys){if(saved[key]===undefined)delete process.env[key];else process.env[key]=saved[key];}
  await fs.rm(root,{recursive:true,force:true});
});
test('same-farm eligible owner application is fixed at 9680 yen; concurrent retry creates only one pending record',async()=>{
  const a=actor('bank-store-a');
  assert.equal(await within(a,()=>getOwnQrBankApplication(a,at)),null);
  await assert.rejects(fs.stat(file(a)),{code:'ENOENT'});
  for(const user of [{...a,plan:'free' as const},{...a,role:'member' as const},{...a,active:false},{...a,email:''},{...a,farmId:'foreign'}])
    await assert.rejects(within(a,()=>applyForQrBank(user,at)),/QR_BANK_OWNER_REQUIRED/);
  const results=await Promise.all([within(a,()=>applyForQrBank(a,at)),within(a,()=>applyForQrBank(a,at))]);
  assert.deepEqual(results.map(r=>r.created).sort(),[false,true]);
  assert.equal(results[0].application.id,results[1].application.id);
  const r=results[0].application;
  assert.equal(r.amountJpy,9680);assert.equal(r.status,'pending_payment');
  assert.equal(r.dueAt,'2026-12-27T14:59:59.999Z');
  assert.equal(await within(a,()=>allowsQrManagement(a,process.env,at.getTime())),false);
  const before=await fs.readFile(file(a),'utf8');
  assert.equal((await within(a,()=>getOwnQrBankApplication(a,at)))?.id,r.id);
  assert.equal(await fs.readFile(file(a),'utf8'),before);
});
test('operator payment confirmation is isolated, idempotent, exact amount and valid owner required',async()=>{
  const a=actor('bank-store-b');
  await fs.mkdir(path.dirname(file(a)),{recursive:true});
  const cattle=path.join(path.dirname(file(a)),'cattle.json');
  const baseBank=path.join(root,'bank-transfer-applications.json');
  const baseStripe=path.join(root,'stripeSubscriptions.json');
  const users=path.join(root,'users.json');
  await fs.writeFile(cattle,'[{"id":"test-cow"}]');
  await fs.writeFile(baseBank,'[{"id":"base-bank"}]');
  await fs.writeFile(baseStripe,'[{"id":"base-stripe"}]');
  await fs.writeFile(users,'[{"id":"base-user"}]');
  const {application}=await within(a,()=>applyForQrBank(a,at));
  const now=new Date('2026-12-21T01:00:00.000Z');
  const confirm=(amount=9680,user:AuthUser|null=a,id=application.id)=>confirmQrBankPayment(a.farmId,id,'operator-test',amount,async()=>user,now);
  const original=await fs.readFile(file(a),'utf8');
  await assert.rejects(confirm(9679),/INVALID_CONFIRMATION/);
  await assert.rejects(confirm(9680,{...a,plan:'free'}),/OWNER_REQUIRED/);
  await assert.rejects(confirm(9680,{...a,farmId:'other'}),/OWNER_REQUIRED/);
  await assert.rejects(confirm(9680,a,'wrong-application'),/NOT_FOUND/);
  assert.equal(await fs.readFile(file(a),'utf8'),original);
  const results=await Promise.all([confirm(),confirm()]);
  assert.deepEqual(results.map(r=>r.alreadyActive).sort(),[false,true]);
  const record=results[0].application;
  assert.equal(record.expiresAt,'2027-12-21T01:00:00.000Z');
  assert.equal(record.confirmedBy,'operator-test');assert.equal(record.receivedAmountJpy,9680);
  assert.equal(await within(a,()=>allowsQrManagement(a,process.env,now.getTime())),true);
  assert.equal(await within(a,()=>allowsQrManagement({...a,plan:'free'},process.env,now.getTime())),false);
  assert.equal(await within(a,()=>allowsQrManagement({...a,id:'other-owner'},process.env,now.getTime())),false);
  const expires=Date.parse(record.expiresAt!);
  assert.equal(await within(a,()=>allowsQrManagement(a,process.env,expires-1)),true);
  assert.equal(await within(a,()=>allowsQrManagement(a,process.env,expires)),false);
  await assert.rejects(within(a,()=>applyForQrBank(a,now)),/ALREADY_ACTIVE/);
  await assert.rejects(within(a,()=>cancelPendingQrBank(a,record.id,now)),/NOT_PENDING/);
  assert.deepEqual(await Promise.all([cattle,baseBank,baseStripe,users].map(p=>fs.readFile(p,'utf8'))),
    ['[{"id":"test-cow"}]','[{"id":"base-bank"}]','[{"id":"base-stripe"}]','[{"id":"base-user"}]']);
  const next=await within(a,()=>applyForQrBank(a,new Date(expires)));
  assert.notEqual(next.application.id,record.id);assert.equal(next.application.status,'pending_payment');
  assert.equal((await read(a)).applications.length,2);
  assert.equal((await read(a)).applications[0].confirmedBy,'operator-test');
});
test('expired or cancelled pending applications cannot activate; history retained',async()=>{
  const a=actor('bank-store-c');
  const {application}=await within(a,()=>applyForQrBank(a,at));
  const afterDeadline=new Date(Date.parse(application.dueAt!)+1);
  const original=await fs.readFile(file(a),'utf8');
  assert.equal((await within(a,()=>getOwnQrBankApplication(a,afterDeadline)))?.status,'expired');
  assert.equal(await fs.readFile(file(a),'utf8'),original);
  await assert.rejects(confirmQrBankPayment(a.farmId,application.id,'operator-test',9680,async()=>a,afterDeadline),/NOT_PENDING/);
  const second=(await within(a,()=>applyForQrBank(a,afterDeadline))).application;
  assert.equal((await read(a)).applications[0].status,'expired');
  await within(a,()=>cancelPendingQrBank(a,second.id,afterDeadline));
  await assert.rejects(confirmQrBankPayment(a.farmId,second.id,'operator-test',9680,async()=>a,afterDeadline),/NOT_PENDING/);
  assert.equal((await read(a)).applications[1].status,'cancelled');
  const list=await listQrBankApplications(afterDeadline);
  assert.equal(list.filter(r=>r.farmId===a.farmId).length,2);
});
test('bank and Stripe use the same farm lock/ledger: no overlapping payment method writes',async()=>{
  const a=actor('bank-store-d'),now=Math.floor(at.getTime()/1000);
  const verified:VerifiedQrSubscription={subscriptionId:'sub_BankGuardFixture',customerId:'cus_BankGuardFixture',
    farmId:a.farmId,userId:a.id,period:'monthly',currentPeriodEnd:now+30*86400};
  const update:QrSubscriptionUpdate={eventId:'evt_BankGuardFixture',eventCreated:now,
    subscriptionId:verified.subscriptionId,customerId:verified.customerId,farmId:a.farmId,userId:a.id,
    status:'active',cancelAtPeriodEnd:false,periodEnd:verified.currentPeriodEnd,livemode:false};
  await within(a,()=>applyForQrBank(a,at));
  const before=await fs.readFile(file(a),'utf8');
  assert.equal(await within(a,()=>recordVerifiedQrSubscription(update,verified,now)),'rejected');
  assert.equal(await fs.readFile(file(a),'utf8'),before);
  const b=actor('bank-store-e'),v={...verified,farmId:b.farmId},u={...update,farmId:b.farmId};
  assert.equal(await within(b,()=>recordVerifiedQrSubscription(u,v,now)),'applied');
  const stripe=await fs.readFile(file(b),'utf8');
  await assert.rejects(within(b,()=>applyForQrBank(b,at)),/REVIEW_REQUIRED/);
  assert.equal(await fs.readFile(file(b),'utf8'),stripe);
});
test('malformed and unverified bank ledgers never grant access or overwrite existing record',async()=>{
 const a=actor('bank-store-f');await fs.mkdir(path.dirname(file(a)),{recursive:true});
 await fs.writeFile(file(a),'null');
 await assert.rejects(within(a,()=>applyForQrBank(a,at)),/REVIEW_REQUIRED/);
 assert.equal(await fs.readFile(file(a),'utf8'),'null');
 assert.equal(await within(a,()=>allowsQrManagement(a,process.env,at.getTime())),false);
 assert.equal(isActiveQrBankContract(a,{version:1,farmId:a.farmId,paymentSource:'bank-transfer',applications:[{
  id:'valid-id',userId:a.id,farmId:a.farmId,status:'active',expiresAt:'2027-12-21T00:00:00Z'}]},at.getTime()),false);
});
