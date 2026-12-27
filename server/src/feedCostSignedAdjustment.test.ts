import {test} from 'node:test';
import assert from 'node:assert/strict';
import {calculateMovingAverageCost} from './feedingPairCost';
const base = {feedName:'架空飼料',unit:'kg',bagWeightKg:'',totalWeightKg:'',unitPrice:'',totalPrice:''};
const row = (day:string, transactionType:string, quantity:number, extra:Partial<typeof base>={}) =>
  ({...base,transactionDate:`2026-12-${day}`,transactionType,quantity:String(quantity),...extra});
const cases = [
  {name:'negative kg adjustment before a differently priced purchase',rows:[row('01','入庫',100,{totalPrice:'10000'}),row('02','調整',-20),row('03','入庫',20,{totalPrice:'4000'})],expected:{costUnit:'kg',quantityOnHand:100,inventoryValue:12000,averageUnitCost:120}},
  {name:'negative bag adjustment then outbound',rows:[row('01','入庫',100,{totalPrice:'10000'}),row('02','調整',-1,{unit:'袋',bagWeightKg:'20'}),row('03','入庫',20,{totalPrice:'4000'}),row('04','出庫',10)],expected:{costUnit:'kg',quantityOnHand:90,inventoryValue:10800,averageUnitCost:120}},
  {name:'positive adjustment then full reduction',rows:[row('01','入庫',10,{totalPrice:'1000'}),row('02','調整',2),row('03','調整',-12)],expected:{costUnit:'kg',quantityOnHand:0,inventoryValue:0,averageUnitCost:0}},
  {name:'negative inbound and outbound remain ignored for valuation',rows:[row('01','入庫',10,{totalPrice:'1000'}),row('02','入庫',-2),row('03','出庫',-2)],expected:{costUnit:'kg',quantityOnHand:10,inventoryValue:1000,averageUnitCost:100}},
];
for(const c of cases) test(c.name,()=>assert.deepEqual(calculateMovingAverageCost(c.rows,base.feedName,'kg'),c.expected));
