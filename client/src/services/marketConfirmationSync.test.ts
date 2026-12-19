import { describe, expect, it } from 'vitest';
import type { AnalysisOffspring, AnalysisRecord } from '../utils/maternalAnalysis';
import { getMarketSale, marketGroupId } from '../utils/marketComparison';
import { referenceValues, type SyncableMarket } from './marketBenchmarkSync';
import { legacyMarketConfirmationCandidates, overlayMarketConfirmations, planMarketConfirmationSubmission, type MarketConfirmationSet } from './marketConfirmationSync';

const child:AnalysisOffspring={key:'calf:pc',number:'1234',name:'fixture',birthday:'2026-01-01',sex:'雌',saleSex:'雌',
 sire:'',birthMother:'',geneticMother:'',et:false,sources:[],shippingDate:'2026-08-01',shippingAge:212,
 saleDate:'2026-08-01',price:720000,weight:310,saleConflict:false,marketName:'検証市場',saleRecordId:'sale-pc'};
const row:AnalysisRecord={id:'sale-pc',syncRecordId:'shared-sale',targetNumber:'1234',birthday:child.birthday,
 saleDate:child.saleDate,marketName:child.marketName,sex:'雌',salePrice:'720000',status:'販売済み',targetType:'子牛'};
const {group,sale}=getMarketSale(child)!;
const base:SyncableMarket={...group,id:marketGroupId(group),farmId:'test-farm',revision:1,averageYen:700000,
 overallAverageYen:null,taxBasis:'税込',confirmedSaleKeys:[sale.fingerprint]};
const pc:SyncableMarket={...base,marketCloudBase:{...referenceValues(base),revision:1}};
const phoneChild={...child,key:'calf:phone',saleRecordId:'sale-phone'};
const phoneRow={...row,id:'sale-phone'};
const phone={...pc,confirmedSaleKeys:[]};
const plan=planMarketConfirmationSubmission(pc,pc,undefined,[child],[row],[sale.fingerprint])!;
const set:MarketConfirmationSet={id:plan.id,referenceRevision:plan.referenceRevision,revision:1,proofs:plan.proofs};
describe('portable confirmations: share only explicit complete selections',()=>{
 it('shares one proof without local IDs and resolves it to the phone fingerprint without updating stored data',()=>{
   expect(plan.proofs).toHaveLength(1);
   expect(JSON.stringify(plan)).not.toContain('sale-pc');
   const before=JSON.stringify(phone);
   const overlay=overlayMarketConfirmations([phone],[set],[phoneChild],[phoneRow]);
   expect(overlay.matched).toBe(1);
   expect(overlay.references[0].confirmedSaleKeys).toEqual([getMarketSale(phoneChild)!.sale.fingerprint]);
   expect(JSON.stringify(phone)).toBe(before);
 });
 it('invalidates changed or revoked shared confirmations without modifying legacy local keys',()=>{
   expect(overlayMarketConfirmations([pc],[{...set,proofs:[],revision:2}],[child],[row]).references[0].confirmedSaleKeys).toEqual([]);
   const newer={...pc,marketCloudBase:{...pc.marketCloudBase!,revision:2}};
   expect(overlayMarketConfirmations([newer],[set],[child],[row]).references[0].confirmedSaleKeys).toEqual([]);
   expect(overlayMarketConfirmations([phone],[set],[phoneChild],[{...phoneRow,salePrice:730000}]).held).toBe(1);
   expect(overlayMarketConfirmations([phone],[set],[phoneChild],[phoneRow,{...phoneRow,id:'duplicate'}]).matched).toBe(0);
   expect(pc.confirmedSaleKeys).toEqual([sale.fingerprint]);
 });
 it('allows migration only for never-shared groups and rejects missing/partial or changed identities',()=>{
   expect(legacyMarketConfirmationCandidates([pc],[],[child],[row])).toEqual([plan]);
   expect(legacyMarketConfirmationCandidates([pc],[{...set,proofs:[]}],[child],[row])).toEqual([]);
   expect(legacyMarketConfirmationCandidates([pc],undefined,[child],[row])).toEqual([]);
   expect(planMarketConfirmationSubmission(pc,pc,undefined,[child],[row],[])).toBeNull();
   const pending:SyncableMarket={...pc,marketSyncPending:true};
   expect(planMarketConfirmationSubmission(pending,pc,undefined,[child],[row],[sale.fingerprint])).toBeNull();
   expect(planMarketConfirmationSubmission(pc,pc,set,[child],[{...row,syncRecordId:'different'}],[sale.fingerprint])).toBeNull();
   const revoke=planMarketConfirmationSubmission({...pc,confirmedSaleKeys:[]},pc,set,[child],[row],[sale.fingerprint]);
   expect(revoke).toMatchObject({expectedRevision:1,proofs:[]});
 });
});
