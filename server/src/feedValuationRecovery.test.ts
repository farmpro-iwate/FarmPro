import assert from 'node:assert/strict';
import {test} from 'node:test';
import {outboundValuationBasis,planFeedValuationRecovery,type FeedCostingSnapshot} from './feedingPairCost';
const row=(id:string,date:string,kind:string,q:number,price=0)=>({id,transactionDate:'2026-12-'+date,feedName:'試験',transactionType:kind,quantity:String(q),unit:'kg',bagWeightKg:'',totalWeightKg:'',unitPrice:'',totalPrice:String(price)});
const opening=row('in','01','入庫',10,1000);
const basis=outboundValuationBasis([opening],'試験','kg','2026-12-02',12);
const cost:FeedCostingSnapshot={targetType:'farm',allocationMethod:'none',...basis,allocations:[],calculatedAt:'2026-12-02'};
const out={...row('out','02','出庫',12),costing:cost};
test('full shortage and no retrospective certification from later stock',()=>{
 assert.equal(basis.usedQuantity,12);assert.equal(basis.valuationIssue,'stock-shortage');
 assert.throws(()=>planFeedValuationRecovery([opening,out,row('later','03','入庫',10,1200)],'試験','kg'),/VALUATION_REVIEW_REQUIRED/);
});
test('corrected prior purchase enables certification without changing physical records',()=>{
 const rows=[{...opening,quantity:'20',totalPrice:'2000'},out],before=JSON.stringify(rows);
 const plan=planFeedValuationRecovery(rows,'試験','kg');
 assert.equal(plan[0].costing.usedCost,1200);assert.equal(plan[0].costing.valuationIssue,undefined);
 assert.equal(JSON.stringify(rows),before);
});
test('does not certify a missing receipt price',()=>{
 assert.throws(()=>planFeedValuationRecovery([{...opening,quantity:'20',totalPrice:''},out],'試験','kg'),/VALUATION_REVIEW_REQUIRED/);
});
