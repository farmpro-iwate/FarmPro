import assert from 'node:assert/strict';
import { test } from 'node:test';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { createToken, type AuthUser } from '../authStore';
import { requireAuth } from '../authMiddleware';
import { bankTransferApplicationsRouter } from './bankTransferApplications';

test('LINE bank transfer submission is rejected before any ledger or email work; legacy pending application still works', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'farmpro-line-bank-'));
  const oldDir = process.env.FARMPRO_DATA_DIR;
  const oldSecret = process.env.FARMPRO_AUTH_SECRET;
  const oldOperators = process.env.FARMPRO_OPERATOR_EMAILS;
  process.env.FARMPRO_DATA_DIR = root;
  process.env.FARMPRO_AUTH_SECRET = 'isolated-line-bank-fixture';
  const line = { id:'line-owner', farmId:'farm-line-fixture', farmName:'LINE fixture', name:'LINE owner',
    loginMethod:'line', lineSubject:'UlineBankFixture', role:'owner', active:true, plan:'free' };
  const email = { id:'email-owner', farmId:'farm-email-fixture', farmName:'Email fixture', name:'Email owner',
    email:'email-fixture@example.invalid', passwordSalt:'fixture', passwordHash:'fixture', role:'owner', active:true, plan:'free' };
  process.env.FARMPRO_OPERATOR_EMAILS = email.email;
  const file = path.join(root,'bank-transfer-applications.json');
  const pending = { id:'pending-fixture', userId:email.id, farmId:email.farmId, farmName:email.farmName, name:email.name,
    email:email.email, plan:'standard', amountTaxIncluded:33000, billing:'yearly', status:'pending_payment', createdAt:new Date().toISOString() };
  await fs.writeFile(file, JSON.stringify([pending]));
  await fs.writeFile(path.join(root,'users.json'), JSON.stringify([line,email]));
  const app = express();
  app.use(express.json());
  app.use('/api/bank-transfer-applications',requireAuth,bankTransferApplicationsRouter);
  const server = app.listen(0,'127.0.0.1');
  try {
    await once(server,'listening');
    const address = server.address();
    assert(address && typeof address !== 'string');
    const post = (who: unknown, body: unknown) => fetch('http://127.0.0.1:'+address.port+'/api/bank-transfer-applications',{
      method:'POST', headers:{ 'Content-Type':'application/json', Authorization:'Bearer '+createToken(who as AuthUser) },
      body:JSON.stringify(body),
    });
    const original = await fs.readFile(file,'utf8');
    for (const suppliedEmail of [undefined,'unverified@example.invalid']) {
      await fs.writeFile(path.join(root,'users.json'),JSON.stringify([{...line,...(suppliedEmail ? {email:suppliedEmail}: {})},email]));
      for (const plan of ['standard','pro']) {
        const response = await post(line,{plan,email:email.email,userId:email.id,farmId:email.farmId});
        assert.equal(response.status,409);
        assert.equal((await response.json()).code,'BILLING_EMAIL_REQUIRED');
        assert.equal(await fs.readFile(file,'utf8'),original);
      }
    }
    const normal = await post(email,{plan:'standard'});
    assert.equal(normal.status,200);
    const result = await normal.json();
    assert.equal(result.alreadyPending,true);
    assert.deepEqual(result.application,pending);
    assert.deepEqual(JSON.parse(await fs.readFile(file,'utf8')),[pending]);

    // A malformed pending application from an earlier version must not be activated.
    const legacyBad = { ...pending, id:'old-line-pending', userId:line.id, farmId:line.farmId, email:'unverified@example.invalid' };
    await fs.writeFile(file,JSON.stringify([pending,legacyBad]));
    const usersBefore = await fs.readFile(path.join(root,'users.json'),'utf8');
    const activation = await fetch('http://127.0.0.1:'+address.port+'/api/bank-transfer-applications/'+legacyBad.id+'/activate',{
      method:'POST', headers:{ Authorization:'Bearer '+createToken(email as AuthUser) },
    });
    assert.equal(activation.status,409);
    assert.equal((await activation.json()).code,'BILLING_EMAIL_REQUIRED');
    assert.equal(await fs.readFile(path.join(root,'users.json'),'utf8'),usersBefore);
    assert.deepEqual(JSON.parse(await fs.readFile(file,'utf8')),[pending,legacyBad]);
  } finally {
    server.closeIdleConnections();
    await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
    if (oldDir===undefined) delete process.env.FARMPRO_DATA_DIR; else process.env.FARMPRO_DATA_DIR=oldDir;
    if (oldSecret===undefined) delete process.env.FARMPRO_AUTH_SECRET; else process.env.FARMPRO_AUTH_SECRET=oldSecret;
    if (oldOperators===undefined) delete process.env.FARMPRO_OPERATOR_EMAILS; else process.env.FARMPRO_OPERATOR_EMAILS=oldOperators;
    await fs.rm(root,{recursive:true,force:true});
  }
});
