import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {startAnimalUidTrial} from '../src/animalUidShadowTrialApp.ts';
import {createTrialReview,trialFarmId,trialEmail,trialSelections,trialStoreNames} from '../src/shared/animalUidShadowTrialFixture.ts';
const {IDBFactory}=createRequire(new URL('../../client/package.json',import.meta.url))('fake-indexeddb');
const fetchOriginal=globalThis.fetch;
const password='synthetic-local-verification-only';
const op='33333333-3333-4333-8333-333333333333',clear='44444444-4444-4444-8444-444444444444';
let trial;
const devices=[];
try {
  delete process.env.FARMPRO_SHADOW_TRIAL_SERVER;
  await assert.rejects(startAnimalUidTrial(),/opt-in/);
  process.env.FARMPRO_SHADOW_TRIAL_SERVER='true';process.env.FARMPRO_SHADOW_TRIAL_PASSWORD='short';
  await assert.rejects(startAnimalUidTrial(),/opt-in/);
  process.env.FARMPRO_SHADOW_TRIAL_PASSWORD=password;process.env.PORT='0';
  trial=await startAnimalUidTrial();if(!trial.server.listening)await once(trial.server,'listening');
  const origin='http://127.0.0.1:'+trial.server.address().port;
  globalThis.fetch=(url,init)=>fetchOriginal(origin+url,init);
  for(const endpoint of ['/api/auth/register','/api/usage-analytics','/api/cattle','/api/animal-uid-migration/snapshot','/api/stripe/checkout'])
    assert.equal((await fetch(endpoint)).status,404);
  assert.equal((await fetch('/api/animal-uid-migration/shadow')).status,401);
  assert.equal((await fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'other@example.invalid',password})})).status,401);
  const info=await (await fetch('/api/trial/info')).json();
  const auth=await import('../../client/src/services/authClient.ts');
  const storage=await import('../../client/src/storage/db.ts');
  const api=await import('../../client/src/services/animalUidShadowSync.ts');
  const helper=await import('../../client/src/shadow-trial/device.ts');
  const review=createTrialReview();
  for(const [label,source] of [['PC','pc'],['iPhone-profile','phone'],['Android-profile','phone']]){
    const map=new Map();
    // Separate IDB factory per profile; reset the shared module's cached DB via
    // the anonymous DB name before changing the window in this Node-only test.
    if(devices.length){globalThis.window.localStorage.removeItem('farmpro.authUser');await storage.openFarmProDatabase();}
    const factory=new IDBFactory();
    globalThis.window={indexedDB:factory,localStorage:{getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)}};
    const user=await auth.login(trialEmail,password);assert.equal(user.farmId,trialFarmId);
    const db=await storage.openFarmProDatabase();const read=store=>new Promise((resolve,reject)=>{const r=db.transaction(store,'readonly').objectStore(store).getAll();r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
    await helper.prepareTrialDevice(source,info.bootId);const before=await Promise.all(trialStoreNames.map(read));
    assert.equal((await helper.inspectTrialDevice(source,info.bootId)).originalsMatch,true);
    await assert.rejects(helper.prepareTrialDevice(source==='pc'?'phone':'pc',info.bootId),/別の端末区分/);
    await assert.rejects(helper.prepareTrialDevice(source,crypto.randomUUID()),/試験専用/);
    const args={review,selected:trialSelections,source,operationId:op,expectedGeneration:0};
    const result=await api.stageAnimalUidShadow(args);assert.equal(result.deviceSaved,true);
    await api.stageAnimalUidShadow(args);
    const c=await api.getAnimalUidShadowStatus(trialFarmId),d=await helper.inspectTrialDevice(source,info.bootId);
    assert.equal(helper.corresponding(c,d),true);
    assert.deepEqual(d.localSidecar.entries.map(e=>e.proposedUid).sort(),trialSelections.map(e=>e.proposedUid).sort());
    const res=await fetch('/api/animal-uid-migration/shadow',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+auth.getAuthToken()},
       body:JSON.stringify({action:'stage',expectedGeneration:0,manifest:{...c.manifest,operationId:crypto.randomUUID()}})});
    assert.equal(res.status,409);assert.deepEqual(await api.getAnimalUidShadowStatus(trialFarmId),c);
    assert.deepEqual(await Promise.all(trialStoreNames.map(read)),before);
    devices.push({label,source,window:globalThis.window,before});
    console.log(label+' independent profile: prepare, retry, conflict, original records PASS');
  }
  for(const {label,source,window,before} of devices){
    globalThis.window.localStorage.removeItem('farmpro.authUser');await storage.openFarmProDatabase();
    globalThis.window=window;
    // The final profile's auth was cleared by the cache reset; obtain a new token.
    await auth.login(trialEmail,password);
    const db=await storage.openFarmProDatabase(),read=store=>new Promise((resolve,reject)=>{const r=db.transaction(store,'readonly').objectStore(store).getAll();r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
    const c=await api.getAnimalUidShadowStatus(trialFarmId);
    assert.equal((await api.clearAnimalUidShadow({farmId:trialFarmId,expectedGeneration:c.manifest?c.generation:c.generation-1,operationId:clear,targetOperationId:op})).deviceCleared,true);
    assert.equal((await helper.inspectTrialDevice(source,info.bootId)).localSidecar,null);
    assert.deepEqual(await Promise.all(trialStoreNames.map(read)),before);
    console.log(label+' clear replay and all originals PASS');
  }
  // An unmarked non-empty profile is refused, without overwriting its records.
  globalThis.window.localStorage.removeItem('farmpro.authUser');await storage.openFarmProDatabase();
  const map=new Map();globalThis.window={indexedDB:new IDBFactory(),localStorage:{getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)}};
  await auth.login(trialEmail,password);
  const db=await storage.openFarmProDatabase();
  await new Promise((resolve,reject)=>{const tx=db.transaction('expenses','readwrite');tx.objectStore('expenses').add({id:'unrelated',amount:9});tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});
  await assert.rejects(helper.prepareTrialDevice('pc',info.bootId),/別の記録/);
  const unrelated=await new Promise((resolve,reject)=>{const r=db.transaction('expenses','readonly').objectStore('expenses').getAll();r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
  assert.deepEqual(unrelated,[{id:'unrelated',amount:9}]);
  console.log('nonempty unmarked profile refusal and preservation PASS');
  console.log('PASS: separate trial HTTP app and actual auth, isolated API, 3 fake IndexedDB profiles; not real browser/device.');
}finally{globalThis.fetch=fetchOriginal;if(trial)await trial.close();}
