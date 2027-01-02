import { describe, it, expect } from 'vitest';
import { reviewAnimalUidHistoryPair } from './animalUidHistoryPairReview';
const cow={id:3,identificationNumber:'0000000003',earTag:'0003',name:'Cow',birthday:'2020-01-01'};
const calf={id:1,identificationNumber:'0000000001',calfNumber:'0001',name:'Calf',birthday:'2025-01-01',calvingId:'fixture-calving'};
function fixture(){
 const stores={cattle:[{...cow}],calves:[{...calf},{...calf,id:2,identificationNumber:'0000000002',calfNumber:'0002',name:'Other',calvingId:'other'}],
   sales:[{id:'fixture-sale',targetType:'子牛',calfId:'1',targetNumber:'0001',targetName:'Calf',birthday:'2025-01-01',amount:500000}],
   calvings:[{id:'fixture-calving',cowId:'0003',cowName:'Cow',cattleId:'3',calfId:'1',registeredToCalfLedger:true}]};
 const pc={farmId:'synthetic-history',source:'pc' as const,complete:true,stores};
 const phone={...structuredClone(pc),source:'phone' as const};
 phone.stores.calves[0].id=2;phone.stores.calves[1].id=1;phone.stores.cattle[0].id=9;
 return {pc,phone};
}
describe('two-device historical reference review',()=>{
 it('corroborates event evidence despite swapped sender IDs, without editing original records',()=>{
   const {pc,phone}=fixture(), before=structuredClone({pc,phone});
   const report=reviewAnimalUidHistoryPair(pc,phone);
   expect(report.findings.map(x=>x.status)).toEqual(Array(3).fill('corroborated-review-only'));
   expect(report.findings.map(x=>x.phoneLocalMismatch)).toEqual([true,true,true]);
   expect(report.canWrite).toBe(false);expect(report.requiresCloudReview).toBe(true);
   expect({pc,phone}).toEqual(before);
 });
 it('pairs sales by portable record key, not by a reused device-local record id',()=>{
   const {pc,phone}=fixture();
   Object.assign(pc.stores.sales[0],{syncRecordId:'sale:durable-event'});
   Object.assign(phone.stores.sales[0],{id:'another-local-id',syncRecordId:'sale:durable-event'});
   expect(reviewAnimalUidHistoryPair(pc,phone).findings[0].status).toBe('corroborated-review-only');
   Object.assign(phone.stores.sales[0],{id:'fixture-sale',syncRecordId:'sale:other-event'});
   expect(reviewAnimalUidHistoryPair(pc,phone).findings.slice(0,2).map(x=>x.status)).toEqual(['unpaired','unpaired']);
 });
 it('does not resolve from the numeric local key if historical identity conflicts',()=>{
   const {pc,phone}=fixture();phone.stores.sales[0].targetName='Wrong';
   expect(reviewAnimalUidHistoryPair(pc,phone).findings[0].status).toBe('unresolved');
 });
 it('holds duplicate event keys even if one is deleted',()=>{
   const {pc,phone}=fixture();phone.stores.sales.push({...phone.stores.sales[0],deletedAt:'2026-01-01'} as any);
   expect(reviewAnimalUidHistoryPair(pc,phone).findings[0].status).toBe('ambiguous-event-key');
 });
 it('holds numeric historical keys and missing paired events',()=>{
   const {pc,phone}=fixture();pc.stores.sales[0].id='123';phone.stores.sales[0].id='123';
   expect(reviewAnimalUidHistoryPair(pc,phone).findings[0].status).toBe('ambiguous-event-key');
   phone.stores.sales=[];pc.stores.sales[0].id='fixture-sale';
   expect(reviewAnimalUidHistoryPair(pc,phone).findings[0].status).toBe('unpaired');
 });
 it('holds identity duplicated across ledgers and pending history',()=>{
   const {pc,phone}=fixture();
   phone.stores.cattle.push({...cow,identificationNumber:calf.identificationNumber,birthday:calf.birthday,id:8});
   expect(reviewAnimalUidHistoryPair(pc,phone).findings[0].status).toBe('unresolved');
   Object.assign(pc.stores.calvings[0],{cloudSyncPending:true});
   expect(reviewAnimalUidHistoryPair(pc,phone).findings.slice(1).map(x=>x.status)).toEqual(['unresolved','unresolved']);
 });
 it('refuses incomplete and wrong-farm snapshots',()=>{
   const {pc,phone}=fixture();
   expect(()=>reviewAnimalUidHistoryPair(pc,{...phone,farmId:'other'})).toThrow();
   expect(()=>reviewAnimalUidHistoryPair(pc,{...phone,complete:false})).toThrow();
 });
});
