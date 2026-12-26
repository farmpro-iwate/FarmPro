import { it,expect } from 'vitest';
import type { FarmProBackup } from '../storage/backup';
import { assertLinkedFeedingSnapshot,assertLinkedFeedingReplacement } from './linkedFeedingSnapshotGuard';
const f={id:'f',pairOperation:'operation',amount:'3',unit:'kg',feedName:'fixture',feedingDate:'2026-12-26',cloudUpdatedAt:'2026-12-26T00:00:00Z'};
const i={id:'i',pairOperation:'operation',pairFeedingId:'feeding:f',quantity:'3',unit:'kg',feedName:'fixture',transactionDate:'2026-12-26',transactionType:'出庫',cloudUpdatedAt:'2026-12-26T00:00:00Z'};
const stores=(feedings:any[],feedInventory:any[])=>({feedings,feedInventory}) as FarmProBackup['stores'];
it('accepts intact pairs and unchanged snapshots',()=>{
 const value=stores([f],[i]);expect(()=>assertLinkedFeedingSnapshot(value)).not.toThrow();
 expect(()=>assertLinkedFeedingReplacement(value,structuredClone(value))).not.toThrow();
});
it('rejects an incomplete pair and independent quantity changes',()=>{
 expect(()=>assertLinkedFeedingSnapshot(stores([f],[]))).toThrow('連動');
 expect(()=>assertLinkedFeedingSnapshot(stores([f],[{...i,quantity:'4'}]))).toThrow('連動');
});
it('rejects replacement or stale data for already managed rows',()=>{
 expect(()=>assertLinkedFeedingReplacement(stores([f],[i]),stores([],[]))).toThrow('連動');
 expect(()=>assertLinkedFeedingReplacement(stores([f],[i]),stores([f],[{...i,costing:{usedCost:999}}]))).toThrow('連動');
});
it('does not change existing non-managed backup behavior',()=>{
 expect(()=>assertLinkedFeedingReplacement(stores([{id:'old'}],[]),stores([],[]))).not.toThrow();
});
