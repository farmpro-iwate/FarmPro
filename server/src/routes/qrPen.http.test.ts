import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import type { Server } from 'node:http';
import express from 'express';
import { runWithFarm } from '../farmContext';
import { qrPenRouter } from './qrPen';
import { createQrToken, digestQrToken } from '../qrToken';
import { recordVerifiedQrSubscription } from '../qrContractLedger';
import type { VerifiedQrSubscription } from '../qrStripeSubscriptionVerification';
import type { QrSubscriptionUpdate } from '../qrSubscriptionLifecycle';

// Isolated HTTP integration tests; never start app.ts or touch production data.
const previousDataDir = process.env.FARMPRO_DATA_DIR;
const previousAuthSecret = process.env.FARMPRO_AUTH_SECRET;
const previousQrAccess = process.env.FARMPRO_QR_ADDON_ACCESS_ENABLED;
let temporaryDataDir = '';
let server: Server;
let origin = '';
const farmA = 'qr-test-farm-a';
const farmB = 'qr-test-farm-b';
type Actor = { active: boolean; id: string; farmId: string; plan: 'free' | 'standard' | 'pro'; role: 'owner' | 'member' };
const ownerA: Actor = { id: 'owner-a', active: true, farmId: farmA, plan: 'standard', role: 'owner' };
const ownerB: Actor = { id: '22222222-2222-4222-8222-222222222222', active: true, farmId: farmB, plan: 'pro', role: 'owner' };
const memberA: Actor = { ...ownerA, id: 'member-a', role: 'member' };
const actors: Record<string, Actor> = { 'owner-a': ownerA, 'owner-b': ownerB, 'member-a': memberA, free: { ...ownerA, id: 'free', plan: 'free' } };
const fixturePath = (farm: string, name: string) => path.join(temporaryDataDir, 'farms', farm, name);
async function putFixture(farm: string, name: string, data: unknown) {
  const target = fixturePath(farm, name);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, JSON.stringify(data), 'utf8');
}
const sakuraIdentity = { earTag: '9001', identificationNumber: 'official-9001', name: 'さくら', birthday: '2020-01-01', sex: '雌' };
const hanaIdentity = { earTag: '2022', identificationNumber: 'official-2022', name: 'はな', birthday: '2026-01-02', sex: '雄' };
const request = (actor: string | null, url: string, method = 'GET', body?: unknown) =>
  fetch(origin + '/api/qr-management' + url, {
    method,
    headers: { ...(actor ? { 'X-Test-Actor': actor } : {}), 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

before(async () => {
  temporaryDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'farmpro-qr-http-'));
  process.env.FARMPRO_DATA_DIR = temporaryDataDir;
  delete process.env.FARMPRO_QR_ADDON_ACCESS_ENABLED;
  process.env.FARMPRO_AUTH_SECRET = 'isolated-qr-test-secret';
  process.env.FARMPRO_QR_PILOT_FARM_ID = farmA;
  process.env.FARMPRO_QR_PILOT_UNTIL = '2099-01-01T00:00:00Z';
  await putFixture(farmA, 'cattle-record-sync.json', [
    { id: 'ear:9001', earTag: '9001', identificationNumber: 'official-9001', name: 'さくら',
      birthday: '2020-01-01', sex: '雌' },
  ]);
  await putFixture(farmA, 'calves-sync.json', [
    { id: 'manual-calf:test21', calfNumber: 'TEMP-021', identificationNumber: '',
      name: '子牛', birthday: '2026-01-01', sex: '雌', managementStatus: '育成中' },
    { id: 'manual-calf:test22', calfNumber: '2022', identificationNumber: 'official-2022', name: 'はな', birthday: '2026-01-02', sex: '雄', managementStatus: '育成中' },
    { id: 'manual-calf:test23', calfNumber: '2023', identificationNumber: 'official-2023', name: '販売済', birthday: '2026-01-03', sex: '雌', managementStatus: '販売済み' },
  ]);
  await putFixture(farmB, 'cattle-record-sync.json', [
    { id: 'ear:9001', earTag: 'B-11', identificationNumber: 'official-b', name: '別農場の牛',
      birthday: '2021-01-01', sex: '雌' },
  ]);
  await putFixture(farmB, 'calves-sync.json', []);
  const app = express();
  app.use(express.json());
  app.use('/api/qr-management', (req, res, next) => {
    const actor = actors[String(req.header('X-Test-Actor') || '')];
    if (!actor) { res.status(401).json({ message: 'Login required' }); return; }
    res.locals.authUser = actor as typeof res.locals.authUser;
    runWithFarm(actor.farmId, next);
  }, qrPenRouter);
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  origin = 'http://127.0.0.1:' + address.port;
});
after(async () => {
  if (previousQrAccess === undefined) delete process.env.FARMPRO_QR_ADDON_ACCESS_ENABLED;
  else process.env.FARMPRO_QR_ADDON_ACCESS_ENABLED = previousQrAccess;
  delete process.env.FARMPRO_QR_PILOT_FARM_ID;
  delete process.env.FARMPRO_QR_PILOT_UNTIL;
  server?.closeAllConnections();
  if (server) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  if(previousAuthSecret===undefined)delete process.env.FARMPRO_AUTH_SECRET;
  else process.env.FARMPRO_AUTH_SECRET=previousAuthSecret;
  if (previousDataDir === undefined) delete process.env.FARMPRO_DATA_DIR;
  else process.env.FARMPRO_DATA_DIR = previousDataDir;
  if (temporaryDataDir) await fs.rm(temporaryDataDir, { recursive: true, force: true });
});


test('authenticated pilot access, cloud ledger placement, token rotation and fail-closed scan', async () => {
  assert.equal((await request(null,'/pens')).status,401);
  for (const actor of ['owner-b','member-a','free']) {
    assert.deepEqual(await (await request(actor,'/access')).json(),{available:false});
    assert.equal((await request(actor,'/pens/management')).status,403);
  }
  assert.deepEqual(await (await request('owner-a','/access')).json(),{available:true});
  const cattleBefore=await fs.readFile(fixturePath(farmA,'cattle-record-sync.json'),'utf8');
  const calvesBefore=await fs.readFile(fixturePath(farmA,'calves-sync.json'),'utf8');
  const view=await (await request('owner-a','/pens/management')).json() as {animals:Array<{id:string;syncId:string;kind:string;name:string}>,revision:number};
  assert.deepEqual(view.animals.map(r=>r.name).sort(),['さくら','はな']);
  const cow=view.animals.find(r=>r.kind==='cattle')!;
  assert.equal(cow.syncId,'ear:9001');
  assert.match(cow.id,/^qra1_[a-f0-9]{64}$/);
  const created=await request('owner-a','/pens','POST',{name:'試験牛房',expectedRevision:0});
  assert.equal(created.status,201);
  const roster=await created.json() as {pens:Array<{id:string}>,revision:number};
  const penId=roster.pens[0].id;
  const move=(id:string,rev:number,identity:unknown=sakuraIdentity)=>request('owner-a','/pens/move-animal','POST',{animal:{kind:'cattle',recordId:id},expectedIdentity:identity,expectedRevision:rev,expectedFromPenId:null,toPenId:penId});
  assert.equal((await move('11',1)).status,400);
  assert.equal((await move(cow.id,1,{...sakuraIdentity,sex:'雄'})).status,409);
  assert.equal((await move(cow.id,1)).status,200);
  assert.equal((await move(cow.id,1)).status,409);
  const detail=await (await request('owner-a','/pens/'+penId+'/animals')).json() as {animals:Array<{id:string;syncId:string}>};
  assert.equal(detail.animals[0].syncId,'ear:9001');
  const issue=(kind:string,recordId:string)=>request('owner-a','/labels/rotate','POST',{kind,recordId});
  assert.equal((await issue('cattle','11')).status,400);
  const status=(kind:string,recordId:string,actor='owner-a')=>request(actor,'/labels/status','POST',{kind,recordId});
  const firstIssue=(kind:string,recordId:string)=>request('owner-a','/labels/issue','POST',{kind,recordId});
  assert.equal((await status('pen',penId,'owner-b')).status,403);
  assert.deepEqual(await (await status('pen',penId)).json(),{issued:false});
  // Merely opening either print screen does not create a token ledger.
  assert.equal((await request('owner-b','/labels/issued')).status,403);
  assert.deepEqual(await (await request('owner-a','/labels/issued')).json(),{subjects:[]});
  await assert.rejects(fs.readFile(fixturePath(farmA,'qr-tokens.json'),'utf8'), {code:'ENOENT'});
  const parallel=await Promise.all([firstIssue('pen',penId),firstIssue('pen',penId)]);
  assert.deepEqual(parallel.map(r=>r.status).sort(),[201,409]);
  const penLabel=parallel.find(r=>r.status===201)!;
  assert.deepEqual(await (await status('pen',penId)).json(),{issued:true});
  const penToken=(await penLabel.json() as {token:string}).token;
  assert.deepEqual(await (await request('owner-a','/resolve','POST',{token:penToken})).json(),{kind:'pen',penId});
  const label=await firstIssue('cattle',cow.id);assert.equal(label.status,201);
  const token=(await label.json() as {token:string}).token;
  const resolve=(t:string,actor='owner-a')=>request(actor,'/resolve','POST',{token:t});
  assert.equal((await resolve(token,'owner-b')).status,403);
  const result=await resolve(token);assert.equal(result.status,200);
  const resultBody=await result.json() as {animal:{syncId:string;name:string}};
  assert.equal(resultBody.animal.syncId,'ear:9001');
  assert.equal(resultBody.animal.name,'さくら');
  const stored=await fs.readFile(fixturePath(farmA,'qr-tokens.json'),'utf8');
  assert.deepEqual(await (await status('cattle',cow.id)).json(),{issued:true});
  assert.equal((await firstIssue('cattle',cow.id)).status,409);
  assert.equal((await resolve(token)).status,200);
  assert.equal(await fs.readFile(fixturePath(farmA,'qr-tokens.json'),'utf8'),stored);
  assert.ok(!stored.includes(token));assert.ok(stored.includes(digestQrToken(token)));
  // A batch with a missing, duplicate or already-issued target changes nothing.
  const calf=view.animals.find(r=>r.kind==='calf')!;
  const calfSubject={kind:'calf',recordId:calf.id};
  const cowSubject={kind:'cattle',recordId:cow.id};
  const batch=(subjects:unknown,actor='owner-a')=>request(actor,'/labels/batch-issue','POST',{subjects});
  assert.equal((await batch([calfSubject],'owner-b')).status,403);
  assert.equal((await batch([calfSubject,calfSubject])).status,400);
  assert.equal((await batch([calfSubject,{kind:'calf',recordId:'qra1_'+'f'.repeat(64)}])).status,409);
  assert.equal((await batch([calfSubject,cowSubject])).status,409);
  assert.equal(await fs.readFile(fixturePath(farmA,'qr-tokens.json'),'utf8'),stored);
  const freshPen=await request('owner-a','/pens','POST',{name:'一括発行牛房',expectedRevision:2});
  assert.equal(freshPen.status,201);
  const freshRoster=await freshPen.json() as {pens:Array<{id:string;name:string}>};
  const freshPenSubject={kind:'pen',recordId:freshRoster.pens.find(p=>p.name==='一括発行牛房')!.id};
  const batchPair=await Promise.all([batch([calfSubject,freshPenSubject]),batch([calfSubject,freshPenSubject])]);
  assert.deepEqual(batchPair.map(r=>r.status).sort(),[201,409]);
  const batchLabels=(await batchPair.find(r=>r.status===201)!.json() as {labels:Array<{kind:string;recordId:string;token:string}>}).labels;
  assert.equal(batchLabels.length,2);
  const batchLedger=await fs.readFile(fixturePath(farmA,'qr-tokens.json'),'utf8');
  for (const l of batchLabels) {
    assert.equal((await resolve(l.token)).status,200);
    assert.ok(!batchLedger.includes(l.token)); assert.ok(batchLedger.includes(digestQrToken(l.token)));
  }
  assert.equal((await resolve(token)).status,200);
  assert.equal((await resolve(penToken)).status,200);
  const issuedList=await (await request('owner-a','/labels/issued')).json() as {subjects:Array<{kind:string;recordId:string}>};
  assert.equal(issuedList.subjects.length,4);
  assert.ok(issuedList.subjects.every(s=>Object.keys(s).length===2));
  // Existing digest-only QR: normal reprint creates ONE new recoverable
  // label, does not revoke the old one, and subsequent prints are read-only.
  const legacyToken=createQrToken();
  const oldRecords=JSON.parse(batchLedger) as Array<Record<string,unknown>>;
  const cowRecord=oldRecords.find(r=>r.recordId===cow.id)!;
  delete cowRecord.reprintNonce; cowRecord.tokenDigest=digestQrToken(legacyToken);
  await putFixture(farmA,'qr-tokens.json',oldRecords);
  const priorLegacy=await fs.readFile(fixturePath(farmA,'qr-tokens.json'),'utf8');
  const print=(subjects:unknown,mode='print',revision?:string,actor='owner-a')=>request(actor,'/labels/batch-print','POST',{subjects,mode,revision});
  const state=async()=>await (await request('owner-a','/labels/print-state')).json() as {subjects:Array<{kind:string;recordId:string}>,revision:string};
  const issuedCow={...cowSubject,issued:true};
  const issuedCalf={...calfSubject,issued:true};
  assert.equal((await print([issuedCow],'print',undefined,'owner-b')).status,403);
  assert.equal((await request(null,'/labels/print-state')).status,401);
  assert.equal((await print([issuedCow,issuedCow])).status,400);
  assert.equal((await print([issuedCow,{...calfSubject,issued:false}])).status,409);
  assert.equal((await print([issuedCow],'rotate')).status,400);
  assert.equal(await fs.readFile(fixturePath(farmA,'qr-tokens.json'),'utf8'),priorLegacy);
  const reprints=await Promise.all([print([issuedCow,issuedCalf]), print([issuedCow,issuedCalf])]);
  assert.deepEqual(reprints.map(r=>r.status),[200,200]);
  const firstLabels=(await reprints[0].json() as {labels:Array<{kind:string;recordId:string;token:string}>}).labels;
  assert.deepEqual(await reprints[1].json(),{labels:firstLabels});
  const newCowToken=firstLabels[0].token;
  assert.notEqual(newCowToken,legacyToken);
  assert.equal(firstLabels[1].token,batchLabels.find(l=>l.kind==='calf')!.token);
  assert.equal((await resolve(legacyToken)).status,200);
  assert.equal((await resolve(newCowToken)).status,200);
  const migratedLedger=await fs.readFile(fixturePath(farmA,'qr-tokens.json'),'utf8');
  assert.equal(JSON.parse(migratedLedger).length,oldRecords.length+1);
  assert.ok(!migratedLedger.includes(newCowToken));
  assert.ok(!migratedLedger.includes(legacyToken));
  assert.equal((await print([issuedCow])).status,200);
  assert.equal(await fs.readFile(fixturePath(farmA,'qr-tokens.json'),'utf8'),migratedLedger);
  // A stale/duplicate rotation cannot invalidate another newly issued label.
  const version=(await state()).revision;
  const rotations=await Promise.all([print([issuedCow],'rotate',version),print([issuedCow],'rotate',version)]);
  assert.deepEqual(rotations.map(r=>r.status).sort(),[200,409]);
  const rotatedCow=(await rotations.find(r=>r.status===200)!.json() as {labels:Array<{token:string}>}).labels[0].token;
  assert.equal((await resolve(legacyToken)).status,404);
  assert.equal((await resolve(newCowToken)).status,404);
  assert.equal((await resolve(rotatedCow)).status,200);
  assert.equal((await resolve(firstLabels[1].token)).status,200);
  assert.equal((await resolve(penToken)).status,200);
  // Changing the derivation secret never invalidates already printed labels;
  // it makes a new reproducible copy if print is requested again.
  process.env.FARMPRO_AUTH_SECRET='isolated-rotated-secret';
  assert.equal((await resolve(rotatedCow)).status,200);
  const newCopy=await print([issuedCow]);assert.equal(newCopy.status,200);
  const rotatedSecretCopy=(await newCopy.json() as {labels:Array<{token:string}>}).labels[0].token;
  assert.notEqual(rotatedSecretCopy,rotatedCow);
  assert.equal((await resolve(rotatedCow)).status,200);
  assert.equal((await resolve(rotatedSecretCopy)).status,200);
  const second=await issue('cattle',cow.id);assert.equal(second.status,201);
  const next=(await second.json() as {token:string}).token;
  assert.equal((await resolve(token)).status,404);
  assert.equal((await resolve(rotatedCow)).status,404);
  assert.equal((await resolve(rotatedSecretCopy)).status,404);
  assert.equal((await resolve(next)).status,200);
  assert.equal(await fs.readFile(fixturePath(farmA,'cattle-record-sync.json'),'utf8'),cattleBefore);
  assert.equal(await fs.readFile(fixturePath(farmA,'calves-sync.json'),'utf8'),calvesBefore);
  const original=JSON.parse(cattleBefore) as Array<Record<string,unknown>>;
  await putFixture(farmA,'cattle-record-sync.json',[{...original[0],name:'別個体'}]);
  try { assert.equal((await resolve(next)).status,404); }
  finally {await putFixture(farmA,'cattle-record-sync.json',original);}
  assert.equal((await request('owner-a','/labels/revoke','POST',{kind:'cattle',recordId:cow.id})).status,200);
  assert.equal((await resolve(next)).status,404);
  assert.deepEqual(await (await status('cattle',cow.id)).json(),{issued:false});
  const mixedPen=await request('owner-a','/pens','POST',{name:'混合印刷牛房',expectedRevision:3});
  assert.equal(mixedPen.status,201);
  const mixedRoster=await mixedPen.json() as {pens:Array<{id:string;name:string}>};
  const mixedSubject={kind:'pen',recordId:mixedRoster.pens.find(p=>p.name==='混合印刷牛房')!.id,issued:false};
  const beforeMixed=await fs.readFile(fixturePath(farmA,'qr-tokens.json'),'utf8');
  delete process.env.FARMPRO_AUTH_SECRET;
  assert.equal((await print([issuedCalf,mixedSubject])).status,503);
  assert.equal(await fs.readFile(fixturePath(farmA,'qr-tokens.json'),'utf8'),beforeMixed);
  process.env.FARMPRO_AUTH_SECRET='isolated-qr-test-secret';
  const mixedPrint=await print([issuedCalf,mixedSubject]); assert.equal(mixedPrint.status,200);
  const mixedLabels=(await mixedPrint.json() as {labels:Array<{kind:string;recordId:string;token:string}>}).labels;
  assert.equal(mixedLabels[0].token,firstLabels[1].token);
  assert.equal((await resolve(mixedLabels[1].token)).status,200);
  assert.equal((await resolve(penToken)).status,200);
  process.env.FARMPRO_QR_PILOT_UNTIL='2020-01-01T00:00:00Z';
  assert.equal((await resolve(penToken)).status,403);
});


test('paid QR access remains disabled until rollout; verified contract enables only its eligible owner and expires safely', async () => {
  const ledgerPath = fixturePath(farmB, 'qr-addon-contract.json');
  const access = async (actor: string) => (await (await request(actor, '/access')).json()).available;
  process.env.FARMPRO_QR_PILOT_UNTIL = '2099-01-01T00:00:00Z';
  assert.equal(await access('owner-a'), true);
  assert.equal(await access('owner-b'), false);
  await assert.rejects(fs.stat(ledgerPath), {code:'ENOENT'});
  process.env.FARMPRO_QR_ADDON_ACCESS_ENABLED = 'true';
  assert.equal(await access('owner-b'), false);
  await assert.rejects(fs.stat(ledgerPath), {code:'ENOENT'});
  assert.equal((await request('owner-b','/pens/management')).status,403);

  const now = Math.floor(Date.now()/1000);
  const verified: VerifiedQrSubscription = {
    subscriptionId:'sub_QrAccessFixture', customerId:'cus_QrAccessFixture', farmId:farmB,
    userId:ownerB.id, period:'monthly', currentPeriodEnd:now+30*86400,
  };
  const event: QrSubscriptionUpdate = {
    subscriptionId:verified.subscriptionId, customerId:verified.customerId,
    farmId:farmB, userId:ownerB.id, eventId:'evt_QrAccessFixture', eventCreated:now,
    status:'active', cancelAtPeriodEnd:false, periodEnd:verified.currentPeriodEnd,livemode:false,
  };
  assert.equal(await runWithFarm(farmB,()=>recordVerifiedQrSubscription(event,verified,now)), 'applied');
  const before = await fs.readFile(ledgerPath,'utf8');
  delete process.env.FARMPRO_QR_ADDON_ACCESS_ENABLED;
  assert.equal(await access('owner-b'), false);
  assert.equal(await access('owner-a'), true);
  process.env.FARMPRO_QR_ADDON_ACCESS_ENABLED = 'true';
  assert.equal(await access('owner-b'), true);
  const view = await request('owner-b','/pens/management');
  assert.equal(view.status,200);
  assert.deepEqual((await view.json()).animals.map((row:{name:string})=>row.name),['別農場の牛']);
  // All authorization reads leave the verified ledger byte-for-byte unchanged.
  assert.equal(await fs.readFile(ledgerPath,'utf8'),before);
  assert.equal(await access('member-a'),false);
  assert.equal(await access('free'),false);
  const savedActor = {...ownerB};
  try {
    for (const patch of [{plan:'free' as const},{active:false},{role:'member' as const},{id:'unmapped-owner'}]) {
      Object.assign(ownerB,savedActor,patch);
      assert.equal(await access('owner-b'),false);
      assert.equal((await request('owner-b','/pens/management')).status,403);
    }
  } finally { Object.assign(ownerB,savedActor); }

  const raw = JSON.parse(before);
  for (const invalid of [
    {...raw,farmId:farmA},
    {...raw,qrLifecycle:undefined},
    {...raw,expiresAt:'2020-01-01T00:00:00Z',qrLifecycle:{...raw.qrLifecycle,expiresAt:'2020-01-01T00:00:00Z'}},
    {...raw,paymentSource:'bank-confirmed'},
  ]) {
    await putFixture(farmB,'qr-addon-contract.json',invalid);
    assert.equal(await access('owner-b'),false);
  }
  await fs.writeFile(ledgerPath,before);
  // Ending the pilot doesn't affect a legitimately paid contract.
  process.env.FARMPRO_QR_PILOT_UNTIL='2020-01-01T00:00:00Z';
  assert.equal(await access('owner-a'),false);
  assert.equal(await access('owner-b'),true);
  const ended = {...event,status:'canceled',eventId:'evt_QrAccessEnded',eventCreated:now+1,periodEnd:null};
  assert.equal(await runWithFarm(farmB,()=>recordVerifiedQrSubscription(ended,{...verified,currentPeriodEnd:null},now+1)),'applied');
  assert.equal(await access('owner-b'),false);
  assert.equal((await request('owner-b','/pens/management')).status,403);
});
