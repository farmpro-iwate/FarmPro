// Test-only browser entry. All business calls are the unchanged candidate services.
const status=document.getElementById('status')!, result=document.getElementById('result')!;
const buttons=[...document.querySelectorAll('button')];
const key=new URLSearchParams(location.search).get('key');
const say=(s:string)=>{ result.textContent=s+'\n'+result.textContent; };
const run=async(fn:()=>Promise<void>)=>{buttons.forEach(b=>b.disabled=true);try{await fn();}catch(e){say('確認が必要: '+String(e));}finally{buttons.forEach(b=>b.disabled=false);}};
async function boot(){
 const session=await fetch('/api/fixture-session?key='+encodeURIComponent(key||'')).then(async r=>{if(!r.ok)throw Error('試験セッションを確認できません');return r.json();});
 if(!String(session.user?.farmId).startsWith('physical-fixture-'))throw Error('試験農場以外への接続は禁止');
 localStorage.setItem('farmpro.authUser',JSON.stringify(session.user));
 localStorage.setItem('farmpro.authToken',session.token);
 // LAN HTTP on iOS is not a secure context. Test-only UUID adapter uses Web Crypto
 // CSPRNG; no production source modification or claim of HTTPS/PWA validation.
 const adapted=typeof crypto.randomUUID!=='function';
 if(adapted)Object.defineProperty(crypto,'randomUUID',{value:()=>{const b=crypto.getRandomValues(new Uint8Array(16));b[6]=(b[6]&15)|64;b[8]=(b[8]&63)|128;const h=[...b].map(n=>n.toString(16).padStart(2,'0')).join('');return h.slice(0,8)+'-'+h.slice(8,12)+'-'+h.slice(12,16)+'-'+h.slice(16,20)+'-'+h.slice(20);}});
 const cattle=await import('./services/api'), calves=await import('./services/calfApi'), repo=await import('./storage/repository');
 const market=await import('./services/marketBenchmarkApi'), safety=await import('./services/animalRecordSyncSafety');
 const cow={earTag:'FIXTURE-COW',identificationNumber:'1234567890',name:'試験母牛',birthday:'2024-01-01',sex:'雌',sire:'Fixture',dam:'Fixture',parity:1,blvStatus:'未検査',stage:'繁殖牛',note:'Synthetic fixture only'};
 const calf={calfNumber:'FIXTURE-CALF',identificationNumber:'1234567891',name:'試験子牛',birthday:'2026-08-01',sex:'雌',motherName:'Fixture',sireName:'Fixture',startWeight:30,currentWeight:80,elapsedDays:90,milkAmount:4,starterAmount:1,feedingMethod:'人工哺育',weaningPlannedDate:'',weaningDate:'',weaningStatus:'離乳前',weaningWeight:0,weaningStarterAmount:0,milkEndDate:'',managementStatus:'育成中',note:'Synthetic fixture only'};
 const input={date:'2026-08-19',market:'検証市場',sex:'雌',averageYen:700000,averageWeightKg:310,taxBasis:'税込',confirmedSaleKeys:[]};
 const rows=async(k:string)=>(await (repo.getAllRecords as any)(k)) as any[];
 const report=async(syncMarket=true)=>{
   const [a,b]=await Promise.all([rows('cattle'),rows('calves')]);
   const r=syncMarket?(await market.getMarketBenchmarkSnapshot()).references[0]:undefined;
   const pending=a.filter(x=>x.cloudSyncPending).length+b.filter(x=>x.cloudSyncPending).length;
   say('母牛 '+a.length+'頭 / 子牛 '+b.length+'頭 / 保留 '+pending+'件\n母牛名 '+(a[0]?.name||'-')+' / 市場体重 '+(r?.averageWeightKg??'-')+'kg\n個体共通ID '+(a[0]?.animalUid||'-')+' / '+(b[0]?.animalUid||'-'));
   return {a,b,r,pending};
 };
 const pull=async()=>{await cattle.pullNewerCattleRecordsFromCloud();await calves.getCalfList();return report();};
 const bind=(id:string,fn:()=>Promise<void>)=>{document.getElementById(id)!.addEventListener('click',()=>void run(fn));};
 bind('create',async()=>{
  const existing=await pull();if(existing.a.length||existing.b.length||existing.r)throw Error('既に試験データがあります。重複登録せず受信してください。');
  await cattle.createCattle(cow as any);await calves.createCalf(calf as any);
  await market.saveMarketBenchmark(input as any,null,safety.getAnimalSyncContext());
  const d=await pull();if(d.a.length!==1||d.b.length!==1||d.pending!==0||d.r?.averageWeightKg!==310||!d.a[0].animalUid||!d.b[0].animalUid)throw Error('初期データ不一致');
  say('PASS 1: 登録・送信');
 });
 bind('pull',async()=>{
  const d=await pull();if(d.a.length!==1||d.b.length!==1||d.pending!==0)throw Error('受信件数または保留状態が未確認');
  if(d.a[0].name==='試験母牛'&&d.r?.averageWeightKg===310)say('PASS 2: 受信');
  else if(d.a[0].name==='iPhone編集済み'&&d.r?.averageWeightKg===315)say('PASS 5: 双方向更新・重複なし');
  else throw Error('受信値が期待と一致しません');
 });
 bind('offline',async()=>{
  const a=await rows('cattle');if(a.length!==1)throw Error('先に受信してください');
  await cattle.updateCattle(String(a[0].id),{...cow,name:'iPhone編集済み'} as any);
  const m=await market.getMarketBenchmarkSnapshot();const r=m.references[0];if(!r)throw Error('市場平均の端末記録がありません');
  if(!m.syncError)throw Error('市場APIに接続できています。Wi-Fi/モバイル通信を切ってから再試験してください');
  await market.saveMarketBenchmark({...input,averageWeightKg:315} as any,r.revision,safety.getAnimalSyncContext());
  const c=await rows('cattle');const local=await market.getMarketBenchmarkSnapshot();
  if(c[0]?.name!=='iPhone編集済み'||c[0]?.cloudSyncPending!==true||local.references[0]?.averageWeightKg!==315||!local.syncError)throw Error('オフライン保存が未確認');
  say('PASS 3: 電波なしで端末保存・未送信保持');
 });
 bind('retry',async()=>{
  await cattle.retryPendingCattleSync();await calves.retryPendingCalfSync();const d=await pull();
  if(d.a.length!==1||d.b.length!==1||d.pending!==0||d.a[0].name!=='iPhone編集済み'||d.r?.averageWeightKg!==315||(d.r as any)?.marketSyncPending)throw Error('再送未確認');
  const count=await Promise.all([cattle.retryPendingCattleSync(),calves.retryPendingCalfSync()]);
  if(count.some(n=>n!==0))throw Error('再送の重複防止が未確認');
  say('PASS 4: 再接続・再送・二重登録防止');
 });
 bind('read',async()=>{await report(false);});
 status.textContent='試験サーバーに接続しました。'+(adapted?' LAN HTTPの試験用UUID補助あり（本番HTTPSは未試験）':' ブラウザのUUID機能を使用。');buttons.forEach(b=>b.disabled=false);
}
void boot().catch(e=>{status.textContent='接続失敗: '+String(e);});
