import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { runWithFarm } from './farmContext';
import type { AuthUser } from './authStore';
import { getQrContractOverview } from './qrContractOverview';
import { applyForQrBank, confirmQrBankPayment, cancelPendingQrBank } from './qrBankTransferStore';
import { QR_CONTRACT_FILE } from './qrContractLedger';

test('overview gates public UI and bank receipt; never initializes, shares or rewrites records',async()=>{
 const env={FARMPRO_QR_ADDON_ACCESS_ENABLED:'false',FARMPRO_QR_BANK_APPLICATION_ENABLED:'false'};
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'qr-overview-'));
 const prev=process.env.FARMPRO_DATA_DIR;process.env.FARMPRO_DATA_DIR=root;
 const owner:AuthUser={id:'owner',farmId:'farm',name:'owner',farmName:'Farm',email:'owner@example.invalid',role:'owner',active:true,plan:'standard'};
 const at=Date.now(),now=new Date(at);
 const read=(e:NodeJS.ProcessEnv=env,a=owner,t=at)=>runWithFarm(owner.farmId,()=>getQrContractOverview(a,e,t));
 const file=path.join(root,'farms',owner.farmId,QR_CONTRACT_FILE);
 try{
  assert.equal((await read()).visible,false);
  let summary=await read({...env,FARMPRO_QR_CONTRACT_UI_PREVIEW_ENABLED:'true'});
  assert.equal(summary.visible,true);assert.equal(summary.canApplyBank,false);assert.equal(summary.canStartCard,false);
  await assert.rejects(fs.stat(file),{code:'ENOENT'});
  const live={FARMPRO_QR_ADDON_ACCESS_ENABLED:'true',FARMPRO_QR_BANK_APPLICATION_ENABLED:'true',
    FARMPRO_BANK_NAME:'試験銀行',FARMPRO_BANK_BRANCH:'試験支店',FARMPRO_BANK_ACCOUNT_TYPE:'普通',
    FARMPRO_BANK_ACCOUNT_NUMBER:'0000000',FARMPRO_BANK_ACCOUNT_HOLDER:'試験口座',FARMPRO_BANK_TRANSFER_DUE_DAYS:'7'};
  summary=await read(live);assert.equal(summary.canApplyBank,true);
  assert.equal((await read(live,{...owner,plan:'free'})).visible,false);
  assert.equal((await read(live,{...owner,role:'member'})).visible,false);
  assert.equal((await read(live,{...owner,farmId:'other'})).visible,false);
  const first=await runWithFarm(owner.farmId,()=>applyForQrBank(owner,now));
  summary=await read(live);
  assert.equal(summary.status,'pending_payment');assert.equal(summary.canCancelBank,true);
  assert.equal(summary.canApplyBank,false);assert.equal(summary.access,false);
  assert.equal(summary.applicationId,first.application.id);
  assert.equal((await read(live,{...owner,id:'other'})).applicationId,null);
  await runWithFarm(owner.farmId,()=>cancelPendingQrBank(owner,first.application.id,now));
  summary=await read(live);assert.equal(summary.status,'ended');assert.equal(summary.canApplyBank,true);
  const second=await runWithFarm(owner.farmId,()=>applyForQrBank(owner,now));
  const paid=await confirmQrBankPayment(owner.farmId,second.application.id,'operator',9680,async()=>owner,now);
  const before=await fs.readFile(file,'utf8');
  summary=await read(live);assert.equal(summary.status,'active');assert.equal(summary.access,true);
  assert.equal(summary.canApplyBank,false);assert.equal(summary.canCancelBank,false);
  assert.equal(summary.expiresAt,paid.application.expiresAt);
  assert.equal((await read(live,owner,Date.parse(paid.application.expiresAt!))).status,'ended');
  assert.equal(await fs.readFile(file,'utf8'),before);
  await fs.writeFile(file,'null');
  summary=await read(live);assert.equal(summary.status,'review');assert.equal(summary.access,false);assert.equal(summary.canApplyBank,false);
 }finally{if(prev===undefined)delete process.env.FARMPRO_DATA_DIR;else process.env.FARMPRO_DATA_DIR=prev;await fs.rm(root,{recursive:true,force:true});}
});
