import {describe,it,expect} from 'vitest';
import {applyMarketCloud,planMarketSync,referenceValues,type CloudMarketReference,type SyncableMarket} from './marketBenchmarkSync';
const cloud:CloudMarketReference={id:'maternal-market-average:v1:'+JSON.stringify(['2026-08-19','検証市場','雌']),date:'2026-08-19',sex:'雌',market:'検証市場',averageYen:700000,overallAverageYen:null,averageWeightKg:310,overallAverageWeightKg:null,taxBasis:'税込',source:'',revision:1};
const local:SyncableMarket={...cloud,farmId:'farm-a',revision:4,confirmedSaleKeys:[],marketCloudBase:cloud};
describe('market reference sync without device-local sale confirmation',()=>{
 it('plans creates and reads without a shared base',()=>{
  expect(planMarketSync(undefined,cloud)).toBe('pull');
  expect(planMarketSync({...local,marketCloudBase:undefined},undefined)).toBe('push');
  expect(planMarketSync({...local,marketCloudBase:undefined,averageYen:720000},cloud)).toBe('conflict');
  expect(planMarketSync(local,undefined)).toBe('conflict');
 });
 it('uses a verified common base and refuses simultaneous changes and rollback',()=>{
  expect(planMarketSync(local,{...cloud,revision:2,averageYen:710000})).toBe('pull');
  expect(planMarketSync({...local,averageYen:720000},cloud)).toBe('push');
  expect(planMarketSync({...local,averageYen:720000},{...cloud,revision:2,averageYen:710000})).toBe('conflict');
  expect(planMarketSync(local,{...cloud,averageWeightKg:300})).toBe('conflict');
  expect(planMarketSync({...local,marketCloudBase:{...cloud,revision:2}},cloud)).toBe('conflict');
  expect(planMarketSync(local,{...cloud,revision:2})).toBe('ack');
 });
 it('strips sale confirmations from portable data, clears only price/tax-dependent confirmations on changed price',()=>{
  const key=JSON.stringify(['sale-a','child-a','1111','2026-01-01','2026-08-19','検証市場','雌',720000]);
  const confirmed={...local,confirmedSaleKeys:[key]};
  expect(referenceValues(confirmed)).not.toHaveProperty('confirmedSaleKeys');
  expect(referenceValues(confirmed)).not.toHaveProperty('marketCloudBase');
  expect(applyMarketCloud(undefined,cloud,'farm-b').confirmedSaleKeys).toEqual([]);
  expect(applyMarketCloud(confirmed,{...cloud,revision:2,averageWeightKg:315},'farm-a').confirmedSaleKeys).toEqual([key]);
  const changed=applyMarketCloud(confirmed,{...cloud,revision:2,averageYen:720000},'farm-a');
  expect(changed.confirmedSaleKeys).toEqual([]);
  expect(changed.averageWeightKg).toBe(310);
  expect(changed.revision).toBe(5);
  expect(changed.marketCloudBase?.revision).toBe(2);
  expect(changed.marketSyncPending).toBeUndefined();
 });
});
