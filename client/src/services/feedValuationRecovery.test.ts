import {expect,it} from 'vitest';
import {outboundValuationBasis,planFeedValuationRecovery,type FeedCostSourceRecord,type FeedCostingSnapshot} from './feedCostAllocation';
const row=(id:string,date:string,kind:string,q:number,price=0)=>({id,transactionDate:'2026-12-'+date,feedName:'試験',transactionType:kind,quantity:String(q),unit:'kg',bagWeightKg:'',totalWeightKg:'',unitPrice:'',totalPrice:String(price)});
const opening=row('in','01','入庫',10,1000);
const basis=outboundValuationBasis([opening],'試験','kg','2026-12-02',12);
const cost:FeedCostingSnapshot={targetType:'farm',allocationMethod:'none',...basis,allocations:[],calculatedAt:'2026-12-02'};
const out={...row('out','02','出庫',12),costing:cost};
it('full shortage quantity and explicit uncertainty',()=>{expect(basis).toMatchObject({usedQuantity:12,usedCost:0,valuationIssue:'stock-shortage'});});
it('later stocktake/restock cannot certify past shortage',()=>{expect(()=>planFeedValuationRecovery([opening,out,row('later','03','入庫',10,1200)],'試験','kg')).toThrow('VALUATION_REVIEW_REQUIRED');});
it('corrected historical purchase enables a preview and preserves original rows',()=>{
 const rows=[{...opening,quantity:'20',totalPrice:'2000'},out];const before=JSON.stringify(rows);
 const plan=planFeedValuationRecovery(rows,'試験','kg');expect(plan[0].costing).toMatchObject({usedQuantity:12,usedCost:1200,averageUnitCost:100});
 expect(plan[0].costing.valuationIssue).toBeUndefined();expect(JSON.stringify(rows)).toBe(before);
});
it('never rewrites an observed actual intake or mismatched allocations',()=>{
 const bad={...out,costing:{...cost,usedQuantity:10}};
 expect(()=>planFeedValuationRecovery([{...opening,quantity:'20',totalPrice:'2000'},bad],'試験','kg')).toThrow('VALUATION_REVIEW_REQUIRED');
});
it('does not certify based on a purchase with no documented price',()=>{
 const rows=[{...opening,quantity:'20',totalPrice:''},out];
 expect(()=>planFeedValuationRecovery(rows,'試験','kg')).toThrow('VALUATION_REVIEW_REQUIRED');
});

it('automatic recovery refuses to change a previously confirmed historical amount',async()=>{
 const {planAutomaticFeedValuationRecovery}=await import('./feedCostAllocation');
 const prior={...row('prior','01','出庫',2),createdAt:'2026-12-01T01:00:00Z',
  costing:{...cost,valuationIssue:undefined,usedQuantity:2,usedCost:200,averageUnitCost:100}};
 expect(()=>planAutomaticFeedValuationRecovery([{...opening,createdAt:'2026-12-01T00:00:00Z',quantity:'20',totalPrice:'2200'},prior,out],'試験','kg')).toThrow('VALUATION_REVIEW_REQUIRED');
});
it('automatic recovery rejects unknown/free receipt value and unrelated unresolved units',async()=>{
 const {planAutomaticFeedValuationRecovery}=await import('./feedCostAllocation');
 const corrected={...opening,quantity:'20',totalPrice:'2000'};
 expect(planAutomaticFeedValuationRecovery([corrected,out],'試験','kg')[0].costing.usedCost).toBe(1200);
 expect(()=>planAutomaticFeedValuationRecovery([corrected,out,{...row('zero','03','入庫',1,0),unit:'ロール'}],'試験','kg')).toThrow('VALUATION_REVIEW_REQUIRED');
 expect(()=>planAutomaticFeedValuationRecovery([corrected,out,{...out,id:'other',unit:'ロール'}],'試験','kg')).toThrow('VALUATION_REVIEW_REQUIRED');
});
