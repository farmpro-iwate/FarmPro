import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import express from 'express';
import type { AuthUser } from '../authStore';
import { requireAuth } from '../authMiddleware';
import { runWithFarm } from '../farmContext';
import { stripePortalRouter } from './stripePortal';
import { QR_CONTRACT_FILE } from '../qrContractLedger';
import { getQrContractOverview } from '../qrContractOverview';
import { allowsQrManagement } from '../qrManagementAccess';

test('bank QR HTTP: disabled by default, applicant and operator authorization, exact confirmation; base subscription untouched',async()=>{
  const bankConfig={FARMPRO_BANK_NAME:'試験銀行',FARMPRO_BANK_BRANCH:'試験支店',FARMPRO_BANK_ACCOUNT_TYPE:'普通',
    FARMPRO_BANK_ACCOUNT_NUMBER:'0000000',FARMPRO_BANK_ACCOUNT_HOLDER:'試験口座',FARMPRO_BANK_TRANSFER_DUE_DAYS:'7'};
  const envKeys=[...Object.keys(bankConfig),'FARMPRO_DATA_DIR','FARMPRO_QR_ADDON_ACCESS_ENABLED','FARMPRO_QR_BANK_APPLICATION_ENABLED','FARMPRO_OPERATOR_EMAILS','FARMPRO_QR_PILOT_FARM_ID','FARMPRO_QR_PILOT_UNTIL'];
  const saved=Object.fromEntries(envKeys.map(k=>[k,process.env[k]]));
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'qr-bank-http-'));
  process.env.FARMPRO_DATA_DIR=root;
  process.env.FARMPRO_OPERATOR_EMAILS='operator@example.invalid';
  delete process.env.FARMPRO_QR_PILOT_FARM_ID;delete process.env.FARMPRO_QR_PILOT_UNTIL;
  delete process.env.FARMPRO_QR_ADDON_ACCESS_ENABLED;delete process.env.FARMPRO_QR_BANK_APPLICATION_ENABLED;
  const owner:AuthUser={id:'qr-bank-owner',farmId:'bank-http-farm',farmName:'試験農場',name:'代表者',
    email:'farmer@example.invalid',role:'owner',active:true,plan:'standard'};
  const actors:Record<string,AuthUser>={owner,
    operator:{...owner,id:'qr-bank-operator',farmId:'operator-farm',email:'operator@example.invalid'},
    free:{...owner,id:'qr-bank-free',plan:'free'},
    member:{...owner,id:'qr-bank-member',role:'member'},
    other:{...owner,id:'qr-bank-other',farmId:'other-farm',email:'other@example.invalid'},
  };
  const usersPath=path.join(root,'users.json');
  const userData=JSON.stringify(Object.values(actors).map(a=>({...a,passwordHash:'fixture',passwordSalt:'fixture'})));
  await fs.writeFile(usersPath,userData);
  const bankPath=path.join(root,'bank-transfer-applications.json');
  const stripePath=path.join(root,'stripeSubscriptions.json');
  await fs.writeFile(bankPath,'[{"id":"base-bank"}]');
  await fs.writeFile(stripePath,'[{"id":"base-subscription"}]');
  const file=path.join(root,'farms',owner.farmId,QR_CONTRACT_FILE);
  const app=express();app.use(express.json());app.use('/protected',requireAuth,stripePortalRouter);
  app.use('/fixture',(req,res,next)=>{
    const actor=actors[String(req.header('X-Test-Actor')||'')];
    if(!actor){res.status(401).send();return;}
    res.locals.authUser=actor;runWithFarm(actor.farmId,next);
  },stripePortalRouter);
  const server=app.listen(0,'127.0.0.1');await once(server,'listening');
  const addr=server.address();assert(addr&&typeof addr!=='string');
  const request=(actor:string,route:string,body?:unknown,prefix='/fixture')=>fetch(`http://127.0.0.1:${addr.port}${prefix}/qr-bank${route}`,{
    method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json','X-Test-Actor':actor},
    ...(body===undefined?{}:{body:JSON.stringify(body)})
  });
  const body={confirmedAmountJpy:9680,acceptTerms:true};
  try{
    assert.equal((await request('owner','/applications',body)).status,403);
    assert.equal((await request('owner','/applications',body,'/protected')).status,401);
    process.env.FARMPRO_QR_BANK_APPLICATION_ENABLED='true';
    assert.equal((await request('owner','/applications',body)).status,403);
    await assert.rejects(fs.stat(file),{code:'ENOENT'});
    process.env.FARMPRO_QR_ADDON_ACCESS_ENABLED='true';
    for(const k of Object.keys(bankConfig))delete process.env[k];
    assert.equal((await request('owner','/applications',body)).status,503);
    await assert.rejects(fs.stat(file),{code:'ENOENT'});
    Object.assign(process.env,bankConfig);
    assert.equal((await request('owner','/operator/availability')).status,403);
    assert.equal((await request('operator','/operator/availability')).status,200);
    assert.equal((await request('free','/applications',body)).status,403);
    assert.equal((await request('member','/applications',body)).status,403);
    assert.equal((await request('owner','/applications',{...body,amountJpy:1})).status,400);
    assert.equal((await request('owner','/applications',{...body,confirmedAmountJpy:880})).status,400);
    const response=await request('owner','/applications',body);assert.equal(response.status,201);
    assert.equal(response.headers.get('cache-control'),'no-store');
    const {application}=await response.json();
    assert.equal(application.status,'pending_payment');assert.equal(application.amountJpy,9680);
    const guide=await runWithFarm(owner.farmId,()=>getQrContractOverview(owner));
    assert.equal(guide.bankGuide?.bankName,'試験銀行');assert.equal(guide.bankGuide?.amountJpy,9680);
    assert.equal(guide.bankGuide?.reference,application.id);
    assert.equal((await runWithFarm(actors.other.farmId,()=>getQrContractOverview(actors.other))).bankGuide,null);
    process.env.FARMPRO_BANK_NAME='変更銀行';
    assert.equal((await runWithFarm(owner.farmId,()=>getQrContractOverview(owner))).bankGuide,null);
    process.env.FARMPRO_BANK_NAME=bankConfig.FARMPRO_BANK_NAME;
    const duplicate=await request('owner','/applications',body);assert.equal(duplicate.status,200);
    assert.equal((await duplicate.json()).application.id,application.id);
    const receiptPath='/operator/applications/'+owner.farmId+'/'+application.id+'/confirm';
    const confirm={receivedAmountJpy:9680,confirmReceived:true};
    assert.equal((await request('owner',receiptPath,confirm)).status,403);
    assert.equal((await request('owner','/operator/applications')).status,403);
    assert.equal((await request('operator',receiptPath,{...confirm,confirmReceived:false})).status,400);
    assert.equal((await request('operator',receiptPath,{...confirm,receivedAmountJpy:1})).status,400);
    assert.equal((await request('operator',receiptPath.replace(owner.farmId,'other-farm'),confirm)).status,409);
    assert.equal((await request('other','/applications/'+application.id+'/cancel',{confirmCancel:true})).status,409);
    const listed=await request('operator','/operator/applications');assert.equal(listed.status,200);
    assert.equal((await listed.json()).applications[0].id,application.id);
    assert.equal(await runWithFarm(owner.farmId,()=>allowsQrManagement(owner)),false);
    const activated=await request('operator',receiptPath,confirm);assert.equal(activated.status,200);
    const active=await activated.json();assert.equal(active.application.status,'active');
    const result=await request('operator',receiptPath,confirm);
    const second=await result.json();assert.equal(second.alreadyActive,true);
    assert.equal(second.application.expiresAt,active.application.expiresAt);
    assert.equal(await runWithFarm(owner.farmId,()=>allowsQrManagement(owner)),true);
    assert.equal((await runWithFarm(owner.farmId,()=>getQrContractOverview(owner))).bankGuide,null);
    assert.equal(await runWithFarm(actors.other.farmId,()=>allowsQrManagement(actors.other)),false);
    assert.equal((await request('owner','/applications',body)).status,409);
    assert.equal((await request('owner','/applications/'+application.id+'/cancel',{confirmCancel:true})).status,409);
    assert.equal(await fs.readFile(usersPath,'utf8'),userData);
    assert.equal(await fs.readFile(bankPath,'utf8'),'[{"id":"base-bank"}]');
    assert.equal(await fs.readFile(stripePath,'utf8'),'[{"id":"base-subscription"}]');
  }finally{
    server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));
    for(const key of envKeys){if(saved[key]===undefined)delete process.env[key];else process.env[key]=saved[key];}
    await fs.rm(root,{recursive:true,force:true});
  }
});
