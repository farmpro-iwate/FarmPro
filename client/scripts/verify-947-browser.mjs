import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
const { chromium, webkit, devices } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href);
const farmId = 'browser-fixture-farm';
const origin = 'http://localhost:5173';
const browserUrl = origin + '/fixture-947-browser.html';
const cow = {earTag:'FIXTURE-COW',identificationNumber:'1234567890',name:'Fixture cow',birthday:'2024-01-01',sex:'雌',sire:'Fixture',dam:'Fixture',parity:1,blvStatus:'未検査',stage:'繁殖牛',note:'Synthetic fixture only'};
const calf = {calfNumber:'FIXTURE-CALF',identificationNumber:'1234567891',name:'Fixture calf',birthday:'2026-08-01',sex:'雌',motherName:'Fixture',sireName:'Fixture',startWeight:30,currentWeight:80,elapsedDays:90,milkAmount:4,starterAmount:1,feedingMethod:'人工哺育',weaningPlannedDate:'',weaningDate:'',weaningStatus:'離乳前',weaningWeight:0,weaningStarterAmount:0,milkEndDate:'',managementStatus:'育成中',note:'Synthetic fixture only'};
const browsers=[];
async function newPage(engine, options={}) {
  const browser=await engine.launch({headless:true}); browsers.push(browser);
  const {defaultBrowserType: _browserType, ...contextOptions}=options;
  const context=await browser.newContext({...contextOptions,serviceWorkers:'block'});
  await context.route('**/*', route=>new URL(route.request().url()).origin===origin ? route.continue() : route.abort());
  const page=await context.newPage();
  await page.goto(browserUrl);
  await page.evaluate(async ()=>{
    const session=await fetch('/api/fixture-session').then(r=>r.json());
    localStorage.setItem('farmpro.authUser',JSON.stringify(session.user));
    localStorage.setItem('farmpro.authToken',session.token);
  });
  await load(page);
  return {context,page};
}
async function load(page) {
  await page.evaluate(async ()=>{
    // Match the application's explicit retry-page allowlist; the fixture HTML remains the document.
    history.replaceState(null, '', '/cattle/fixture-browser');
    window.fixture = {
      cattle:await import('/src/services/api.ts'),
      calves:await import('/src/services/calfApi.ts'),
      repo:await import('/src/storage/repository.ts'),
      capture:await import('/src/services/animalUidMigrationCapture.ts'),
      sync:await import('/src/services/deviceSync.ts'),
      backup:await import('/src/storage/backup.ts')
    };
  });
}
const rows=(page,kind)=>page.evaluate(k=>window.fixture.repo.getAllRecords(k),kind);
const cloud=page=>page.evaluate(id=>window.fixture.capture.captureCloudAnimalMigrationSnapshot(id),'browser-fixture-farm');
const local=(page,source)=>page.evaluate(({source,id})=>window.fixture.capture.captureDeviceAnimalMigrationSnapshot(source,id),{source,id:farmId});
const backup=page=>page.evaluate(()=>window.fixture.backup.createFarmProBackup('fixture'));
const stores=b=>JSON.stringify(b.stores);
async function pull(page) {
  await page.evaluate(async()=>{await window.fixture.cattle.pullNewerCattleRecordsFromCloud(); await window.fixture.calves.getCalfList();});
}
async function rejectPending(page) {
  const rejected=await page.evaluate(async()=>{try{await window.fixture.sync.pushLocalToCloud();return false;}catch{return true;}});
  assert.equal(rejected,true,'snapshot must not push offline pending record');
}
try {
  const pc=await newPage(chromium,{viewport:{width:1440,height:900}});
  const phone=await newPage(webkit,devices['iPhone 13']);
  // Start with two real independent IndexedDBs and a real local HTTP server.
  await pc.context.setOffline(true);
  const savedCow=await pc.page.evaluate(input=>window.fixture.cattle.createCattle(input),cow);
  const savedCalf=await pc.page.evaluate(input=>window.fixture.calves.createCalf(input),calf);
  assert.ok(savedCow.animalUid && savedCalf.animalUid && savedCow.animalUid!==savedCalf.animalUid);
  assert.equal((await rows(pc.page,'cattle'))[0].cloudSyncPending,true);
  assert.equal((await rows(pc.page,'calves'))[0].cloudSyncPending,true);
  assert.equal((await cloud(phone.page)).cattle.length,0);
  assert.equal((await cloud(phone.page)).calves.length,0);
  console.log('PASS: offline writes remain on device');
  await pc.context.setOffline(false);
  await rejectPending(pc.page);
  const retried=await pc.page.evaluate(async()=>[await window.fixture.cattle.retryPendingCattleSync(),await window.fixture.calves.retryPendingCalfSync()]);
  assert.deepEqual(retried,[1,1],'both pending records must be acknowledged');
  assert.equal((await rows(pc.page,'cattle'))[0].cloudSyncPending,false);
  assert.equal((await rows(pc.page,'calves'))[0].cloudSyncPending,false);
  await pull(phone.page);
  const rCow=(await rows(phone.page,'cattle'))[0], rCalf=(await rows(phone.page,'calves'))[0];
  assert.equal(rCow.animalUid,savedCow.animalUid); assert.equal(rCalf.animalUid,savedCalf.animalUid);
  assert.equal((await rows(phone.page,'cattle')).length,1); assert.equal((await rows(phone.page,'calves')).length,1);
  console.log('PASS: reconnect and Chromium-to-WebKit receipt');
  await phone.page.evaluate(({id,input})=>window.fixture.cattle.updateCattle(String(id),input),{id:rCow.id,input:{...cow,name:'Edited on WebKit'}});
  await pc.page.evaluate(()=>history.replaceState(null,'','/fixture-947-browser.html'));
  await pc.page.reload(); await load(pc.page); await pull(pc.page);
  assert.equal((await rows(pc.page,'cattle'))[0].name,'Edited on WebKit');
  assert.equal((await rows(pc.page,'cattle'))[0].animalUid,savedCow.animalUid);
  assert.equal((await rows(pc.page,'calves'))[0].animalUid,savedCalf.animalUid);
  console.log('PASS: WebKit edit received after Chromium reload');
  const beforePC=stores(await backup(pc.page)), beforePhone=stores(await backup(phone.page));
  const beforeCloud=await cloud(pc.page);
  const snapshots=[await local(pc.page,'pc'),await local(phone.page,'phone'),await cloud(pc.page)];
  for(const snapshot of snapshots) {
    assert.equal(snapshot.farmId,farmId); assert.equal(snapshot.complete,true);
    assert.equal(snapshot.cattle.length,1); assert.equal(snapshot.calves.length,1);
    assert.equal(snapshot.cattle[0].animalUid,savedCow.animalUid);
    assert.equal(snapshot.calves[0].animalUid,savedCalf.animalUid);
  }
  assert.equal(stores(await backup(pc.page)),beforePC);
  assert.equal(stores(await backup(phone.page)),beforePhone);
  const afterCloud=await cloud(pc.page);
  assert.deepEqual(afterCloud.cattle,beforeCloud.cattle);
  assert.deepEqual(afterCloud.calves,beforeCloud.calves);
  console.log('PASS: read-only PC/phone/cloud identity reconciliation, no duplicates');
  const count=await pc.page.evaluate(async()=>[await window.fixture.cattle.retryPendingCattleSync(),await window.fixture.calves.retryPendingCalfSync()]);
  assert.deepEqual(count,[0,0]);
  console.log('PASS: repeated retry does not create duplicates');
} finally { await Promise.all(browsers.map(b=>b.close())); }
