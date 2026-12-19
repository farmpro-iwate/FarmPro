import 'fake-indexeddb/auto';
import {beforeEach,afterEach,describe,expect,it,vi} from 'vitest';
import {openFarmProDatabase} from '../storage/db';
import {refreshAuthUserForSync} from './authClient';
import {getMarketBenchmarkSnapshot,saveMarketBenchmark} from './marketBenchmarkApi';
import {type MarketBenchmarkInput,marketGroupId} from '../utils/marketComparison';
import {type CloudMarketReference} from './marketBenchmarkSync';
import {type AnimalSyncContext} from './animalRecordSyncSafety';

vi.mock('../storage/db',()=>({openFarmProDatabase:vi.fn()}));
vi.mock('./authClient',async importOriginal=>({...await importOriginal<typeof import('./authClient')>(),refreshAuthUserForSync:vi.fn()}));
let context:AnimalSyncContext={farmId:'market-test-farm',userId:'user-a',token:'test-token',cloudEnabled:true,planId:'standard'};
vi.mock('./animalRecordSyncSafety',async importOriginal=>{
 const actual=await importOriginal<typeof import('./animalRecordSyncSafety')>();
 return {...actual,getAnimalSyncContext:()=>context,assertAnimalSyncContext:()=>{}};
});
const input:MarketBenchmarkInput={date:'2026-08-19',market:'検証市場',sex:'雌',averageYen:700000,averageWeightKg:310,taxBasis:'税込',confirmedSaleKeys:[]};
let pc:IDBDatabase; let phone:IDBDatabase; let remote:CloudMarketReference|undefined;
async function db(name:string){
 const req=indexedDB.open(name+Math.random(),1);
 req.onupgradeneeded=()=>req.result.createObjectStore('settings',{keyPath:'id'});
 return new Promise<IDBDatabase>((resolve,reject)=>{req.onsuccess=()=>resolve(req.result);req.onerror=reject;});
}
async function use(database:IDBDatabase){vi.mocked(openFarmProDatabase).mockResolvedValue(database);}
const response=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
beforeEach(async()=>{
 context={farmId:'market-test-farm',userId:'user-a',token:'test-token',cloudEnabled:true,planId:'standard'};
 vi.mocked(refreshAuthUserForSync).mockReset();
 pc=await db('pc');phone=await db('phone');remote=undefined;await use(pc);
 vi.stubGlobal('fetch',vi.fn(async(_url:string,options:RequestInit)=>{
  if(options.method==='GET')return response({farmId:context.farmId,references:remote?[remote]:[]});
  const body=JSON.parse(String(options.body));
  expect(body.farmId).toBe(context.farmId);
  expect(body.reference).not.toHaveProperty('confirmedSaleKeys');
  if(body.expectedRevision!==(remote?.revision??null))return response({},409);
  remote={...body.reference,revision:(remote?.revision??0)+1};
  return response({farmId:context.farmId,reference:remote});
 }));
});
afterEach(()=>{vi.unstubAllGlobals();pc.close();phone.close();});
describe('two independent market-settings databases',()=>{
 it('syncs saved price/weight, never copies local confirmations, protects concurrent edits',async()=>{
  const fingerprint=JSON.stringify(['sale-a','child-a','1111','2026-01-01','2026-08-19','検証市場','雌',720000]);
  await saveMarketBenchmark({...input,confirmedSaleKeys:[fingerprint]},null,context);
  const pcFirst=await getMarketBenchmarkSnapshot();
  expect(remote).toMatchObject({id:marketGroupId(input),averageYen:700000,averageWeightKg:310,revision:1});
  expect(pcFirst.references[0].confirmedSaleKeys).toEqual([fingerprint]);
  await use(phone);
  const phoneFirst=await getMarketBenchmarkSnapshot();
  expect(phoneFirst.references[0]).toMatchObject({averageYen:700000,averageWeightKg:310,confirmedSaleKeys:[]});
  await saveMarketBenchmark({...input,averageWeightKg:315},phoneFirst.references[0].revision,context);
  await use(pc);await saveMarketBenchmark({...input,averageYen:720000},pcFirst.references[0].revision,context);
  await getMarketBenchmarkSnapshot();expect(remote?.averageYen).toBe(720000);
  await use(phone);
  const conflict=await getMarketBenchmarkSnapshot();
  expect(conflict.syncIssueCount).toBe(1);
  expect(conflict.references[0]).toMatchObject({averageYen:700000,averageWeightKg:315,marketSyncPending:true});
  expect(remote).toMatchObject({averageYen:720000,averageWeightKg:310});
 });
 it('receives previously saved market prices on a phone with stale free contract after explicit verification',async()=>{
  await saveMarketBenchmark(input,null,context);
  await getMarketBenchmarkSnapshot();
  await use(phone);
  const paid=context;
  context={...context,cloudEnabled:false,planId:'free'};
  expect((await getMarketBenchmarkSnapshot()).references).toEqual([]);
  vi.mocked(refreshAuthUserForSync).mockImplementation(async()=>{
    context=paid;
    return {id:paid.userId!,farmId:paid.farmId!,farmName:'test',name:'test',role:'owner',active:true,plan:'standard'};
  });
  const received=await getMarketBenchmarkSnapshot({verifySession:true});
  expect(received.context.planId).toBe('standard');
  expect(received.references[0]).toMatchObject({averageYen:700000,averageWeightKg:310,confirmedSaleKeys:[]});
  expect(received.syncError).toBeUndefined();
 });
 it('preserves existing market values when authentication/contract verification fails',async()=>{
  await saveMarketBenchmark(input,null,context);
  vi.mocked(refreshAuthUserForSync).mockRejectedValueOnce(new Error('契約情報の通信に失敗'));
  const fetch=vi.mocked(globalThis.fetch); fetch.mockClear();
  const pending=await getMarketBenchmarkSnapshot({verifySession:true});
  expect(pending.syncError).toBe('契約情報の通信に失敗');
  expect(pending.references[0]).toMatchObject({averageYen:700000,marketSyncPending:true});
  expect(fetch).not.toHaveBeenCalled();
 });
 it('keeps offline save and retries on next read',async()=>{
  const fetch=vi.mocked(globalThis.fetch);
  fetch.mockRejectedValueOnce(new Error('offline'));
  await saveMarketBenchmark(input,null,context);
  const offline=await getMarketBenchmarkSnapshot();
  expect(offline.syncError).toBe('offline');
  expect(offline.references[0]).toMatchObject({averageYen:700000,marketSyncPending:true});
  const next=await getMarketBenchmarkSnapshot();
  expect(next.syncError).toBeUndefined();expect(next.references[0]).toMatchObject({averageYen:700000});
  expect(next.references[0]).not.toHaveProperty('marketSyncPending',true);
 });
});
