import { describe, expect, it } from 'vitest';
import type { AnalysisOffspring, AnalysisRecord } from './maternalAnalysis';
import { getMarketSale, marketGroupId, type MarketBenchmark } from './marketComparison';
import { planPortableMarketConfirmations, resolvePortableMarketConfirmation } from './marketConfirmationIdentity';

const child: AnalysisOffspring = { key:'calf:local-a', number:'1234', name:'fixture', birthday:'2026-01-01',
  sex:'去勢', saleSex:'去勢', sire:'', birthMother:'', geneticMother:'', et:false, sources:[],
  shippingDate:'2026-08-01', shippingAge:212, saleDate:'2026-08-01', price:700000, weight:300,
  saleConflict:false, marketName:'検証市場', saleRecordId:'sale-local-a' };
const row: AnalysisRecord = { id:'sale-local-a', syncRecordId:'sale:shared-test', targetNumber:'1234',
  birthday:'2026-01-01', saleDate:'2026-08-01', marketName:'検証市場', sex:'去勢',
  salePrice:'700000', status:'販売済み', targetType:'子牛' };
const {group,sale} = getMarketSale(child)!;
const reference: MarketBenchmark = { ...group, id:marketGroupId(group), farmId:'test-farm', revision:1,
  averageYen:650000, overallAverageYen:680000, taxBasis:'税込', source:'fixture', confirmedSaleKeys:[sale.fingerprint] };
const phoneChild = {...child,key:'calf:local-b',saleRecordId:'sale-local-b'};
const phoneRow = {...row,id:'sale-local-b'};
const phoneRef = {...reference,confirmedSaleKeys:[]};
const plan = (rows: AnalysisRecord[] = [row], refs: MarketBenchmark[] = [reference]) =>
  planPortableMarketConfirmations([child],refs,rows);
describe('portable confirmation identity, read-only planning', () => {
  it('maps exact verified sale to the other device without copying local IDs or mutating data', () => {
    const before = JSON.stringify([child,row,reference,phoneChild,phoneRow,phoneRef]);
    const proofs = plan();
    expect(proofs).toHaveLength(1);
    expect(JSON.stringify(proofs)).not.toContain('local-a');
    expect(resolvePortableMarketConfirmation(proofs[0],[phoneChild],[phoneRef],[phoneRow]))
      .toBe(getMarketSale(phoneChild)!.sale.fingerprint);
    expect(getMarketSale(phoneChild)!.sale.fingerprint).not.toBe(sale.fingerprint);
    expect(JSON.stringify([child,row,reference,phoneChild,phoneRow,phoneRef])).toBe(before);
  });
  it('holds absent confirmation, missing or ambiguous stable ID, and incomplete sales', () => {
    expect(plan([row],[phoneRef])).toEqual([]);
    expect(plan([{...row,syncRecordId:''}])).toEqual([]);
    expect(plan([row,{...row,id:'duplicate'}])).toEqual([]);
    expect(plan([row,{...row,syncRecordId:'another'}])).toEqual([]);
    expect(plan([{...row,status:'出荷予定'}])).toEqual([]);
    expect(plan([row],[reference,reference])).toEqual([]);
  });
  it('rejects changed sale, reference amounts or tax basis and invalid payloads', () => {
    const proof = plan()[0];
    const resolve = (p: unknown, refs: MarketBenchmark[]=[phoneRef], rows: AnalysisRecord[]=[phoneRow]) =>
      resolvePortableMarketConfirmation(p,[phoneChild],refs,rows);
    for (const p of [null,{}, {...proof,price:700001}, {...proof,date:'2026-08-02'},
      {...proof,sex:'雌'}, {...proof,market:'別市場'}, {...proof,version:2}, {...proof,unexpected:true}])
      expect(resolve(p)).toBeNull();
    expect(resolve(proof,[{...phoneRef,taxBasis:'税抜'}])).toBeNull();
    expect(resolve(proof,[{...phoneRef,averageYen:650001}])).toBeNull();
    expect(resolve(proof,[phoneRef],[{...phoneRow,salePrice:'700001'}])).toBeNull();
    expect(resolve(proof,[phoneRef],[phoneRow,{...phoneRow,id:'duplicate'}])).toBeNull();
  });
});
