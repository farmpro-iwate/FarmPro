import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calculateMovingAverageCost, inspectFeedInventoryValuation, feedInventoryUncertainNames, type FeedCostSourceRecord } from './feedingPairCost';

const stock=(day:string, kind:string, quantity:number, price=0, extra:Partial<FeedCostSourceRecord>={}):FeedCostSourceRecord=>({
  feedName:'試験飼料', transactionDate:'2026-12-'+day, transactionType:kind, quantity:String(quantity),
  unit:'kg', bagWeightKg:'', totalWeightKg:'', unitPrice:'', totalPrice:String(price), ...extra,
});
const opening=stock('01','入庫',10,1000);
const later=stock('03','入庫',10,1200);
const inspect=(rows:FeedCostSourceRecord[], asOfDate?:string)=>inspectFeedInventoryValuation(rows,'試験飼料','kg',asOfDate);

test('two independent outbound records keep the signed balance and make valuation uncertain',()=>{
  const rows=[opening,stock('02','出庫',7),stock('02','出庫',7)];
  assert.deepEqual(inspect(rows),{costUnit:'kg',quantityOnHand:-4,inventoryValue:null,averageUnitCost:null,issue:'stock-shortage'});
  assert.deepEqual(inspect([...rows,later]),{costUnit:'kg',quantityOnHand:6,inventoryValue:null,averageUnitCost:null,issue:'stock-shortage'});
});
test('negative bag adjustment is retained and later restock does not certify history',()=>{
  const rows=[opening,stock('02','調整',-1,0,{unit:'袋',bagWeightKg:'15'}),later];
  assert.deepEqual(inspect(rows),{costUnit:'kg',quantityOnHand:5,inventoryValue:null,averageUnitCost:null,issue:'stock-shortage'});
});
test('saved outbound value that leaves a residual after zero stock is not carried into display',()=>{
  const costing={usedCost:800} as FeedCostSourceRecord['costing'];
  const rows=[opening,stock('02','出庫',10,0,{costing}),later];
  const before=JSON.stringify(rows);
  assert.deepEqual(inspect(rows),{costUnit:'kg',quantityOnHand:10,inventoryValue:null,averageUnitCost:null,issue:'cost-balance'});
  assert.equal(calculateMovingAverageCost(rows,'試験飼料','kg').inventoryValue,1400); // unchanged compatibility calculation
  assert.equal(JSON.stringify(rows),before);
});
test('saved cost that exceeds available value is uncertain even with remaining stock',()=>{
  const rows=[opening,stock('02','出庫',3,0,{costing:{usedCost:1200} as FeedCostSourceRecord['costing']})];
  assert.deepEqual(inspect(rows),{costUnit:'kg',quantityOnHand:7,inventoryValue:null,averageUnitCost:null,issue:'cost-balance'});
});
test('PR 1248 accepted normal history still exactly 90 kg, 120 yen/kg and 10800 yen',()=>{
  const rows=[stock('01','入庫',100,10000),stock('02','調整',-20),stock('03','入庫',20,4000),stock('04','出庫',10)];
  assert.deepEqual(inspect(rows),{costUnit:'kg',quantityOnHand:90,inventoryValue:10800,averageUnitCost:120,issue:null});
});
test('tombstones, unrelated feeds, units and future records do not contaminate as-of inspection',()=>{
  const rows=[opening,stock('02','出庫',99,0,{deletedAt:'2026-12-02T12:00:00Z'}),stock('02','出庫',99,0,{feedName:'別飼料'}),stock('02','出庫',99,0,{unit:'個'}),stock('03','出庫',15)];
  assert.deepEqual(inspect(rows,'2026-12-02'),{costUnit:'kg',quantityOnHand:10,inventoryValue:1000,averageUnitCost:100,issue:null});
  assert.deepEqual([...feedInventoryUncertainNames(rows)].sort(),['別飼料','試験飼料'].sort());
});
test('confirmed zero quantity and zero valuation remain distinct from uncertain',()=>{
  assert.deepEqual(inspect([opening,stock('02','出庫',10)]),{costUnit:'kg',quantityOnHand:0,inventoryValue:0,averageUnitCost:0,issue:null});
});

test('explicit uncertainty remains visible even with positive stock',()=>{
  const rows=[opening,stock('02','出庫',3,0,{costing:{usedCost:0,valuationIssue:'sync-unconfirmed'} as FeedCostSourceRecord['costing']})];
  assert.deepEqual(inspect(rows),{costUnit:'kg',quantityOnHand:7,inventoryValue:null,averageUnitCost:null,issue:'sync-unconfirmed'});
});

test('missing receipt price leaves quantity visible and monetary values unresolved; explicit zero is distinct',()=>{
  const unknown=stock('02','入庫',10,0,{totalPrice:'',unitPrice:'',taxExcludedPrice:''});
  assert.deepEqual(inspect([opening,unknown]),{costUnit:'kg',quantityOnHand:20,inventoryValue:null,averageUnitCost:null,issue:'cost-balance'});
  assert.deepEqual(inspect([opening,{...unknown,totalPrice:'0'}]),{costUnit:'kg',quantityOnHand:20,inventoryValue:1000,averageUnitCost:50,issue:null});
});
