import { describe, expect, it } from 'vitest';
import { FeedCostUnconfirmedError, sumPortableFeedCosts } from './feedAllocationIdentity';

const a = { id: 2, earTag: '1001', name: 'A牛', birthday: '2025-01-01' };
const b = { id: 3, earTag: '1002', name: 'B牛', birthday: '2025-02-01' };
const outbound = (override: Partial<{animalId:string;earTag:string;animalName:string;allocatedCost:number}> = {}) => [{
  transactionType: '出庫', transactionDate: '2026-01-02', costing: {
    allocations: [{ animalType: 'cattle' as const, animalId: '3', earTag: '1001', animalName: 'A牛', allocatedCost: 500, ...override }],
  },
}];
describe('portable feed allocation attribution', () => {
  it('assigns the same cost to the verified animal on two devices with different keys', () => {
    const rows = outbound();
    const before = JSON.stringify(rows);
    expect(sumPortableFeedCosts(rows,[a,b],'cattle','2')).toBe(500);
    expect(sumPortableFeedCosts(rows,[a,b],'cattle','3')).toBe(0);
    expect(sumPortableFeedCosts(rows,[{...a,id:9},{...b,id:2}],'cattle','9')).toBe(500);
    expect(JSON.stringify(rows)).toBe(before);
  });
  it('rejects a duplicate tag without choosing either candidate', () => {
    expect(() => sumPortableFeedCosts(outbound(),[a,b,{...a,id:4}],'cattle','2')).toThrow('個体照合');
  });
  it('rejects a contradictory or missing identity rather than manufacturing a zero cost', () => {
    for (const row of [outbound({animalName:'別の牛'}), outbound({earTag:''}), outbound({animalName:''})]) {
      expect(() => sumPortableFeedCosts(row,[a,b],'cattle','2')).toThrow('個体照合');
    }
  });
  it('holds costs when a record has a stale ear tag but the same name', () => {
    expect(() => sumPortableFeedCosts(outbound({earTag:'9999', animalId:'9'}),[a,b],'cattle','2')).toThrow('個体照合');
  });
  it('does not count two allocation rows for the same animal twice', () => {
    const rows = outbound();
    rows[0].costing.allocations.push({...rows[0].costing.allocations[0], animalId:'9'});
    expect(() => sumPortableFeedCosts(rows,[a,b],'cattle','2')).toThrow('個体照合');
  });
  it('rejects a sale ear tag that conflicts with the local selected animal', () => {
    expect(() => sumPortableFeedCosts(outbound(),[a,b],'cattle','3','1001')).toThrow('個体照合');
  });
  it('rejects an allocation before the matched animal was born', () => {
    expect(() => sumPortableFeedCosts(outbound(),[{...a,birthday:'2026-02-01'},b],'cattle','2')).toThrow('個体照合');
  });
  it('allows a unique calving-derived temporary key without a name', () => {
    const calf = { id: 5, calfNumber:'TEMP-calving_test', calvingId:'calving_test', birthday:'2025-12-01' };
    const rows = outbound({animalId:'8',earTag:'TEMP-calving_test',animalName:''}).map(row=>({...row,costing:{allocations:row.costing.allocations.map(item=>({...item,animalType:'calf' as const}))}}));
    expect(sumPortableFeedCosts(rows,[calf],'calf','5')).toBe(500);
  });
});

it('保留原価は0円として集計せず、端末IDが異なっても同じ個体の集計を保留する', () => {
  const rows = outbound({allocatedCost:0}).map(row=>({...row,costing:{...row.costing,valuationIssue:'stock-shortage'}}));
  const before=JSON.stringify(rows);
  expect(()=>sumPortableFeedCosts(rows,[a,b],'cattle','2')).toThrow(FeedCostUnconfirmedError);
  expect(()=>sumPortableFeedCosts(rows,[{...a,id:9},{...b,id:2}],'cattle','9')).toThrow(FeedCostUnconfirmedError);
  expect(sumPortableFeedCosts(rows,[a,b],'cattle','3')).toBe(0);
  expect(JSON.stringify(rows)).toBe(before);
});
