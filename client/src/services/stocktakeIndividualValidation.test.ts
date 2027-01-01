import { describe,expect,it } from 'vitest';
import { validStocktakeIndividualAllocation as valid } from './stocktakeIndividualValidation';
const animal=(animalType:string,animalId:string,earTag:string,allocatedQuantity:number)=>({animalType,animalId,earTag,animalName:'架空牛',allocatedQuantity,allocatedCost:allocatedQuantity*100});
const individual=()=>({quantity:'6',costing:{targetType:'individual',allocationMethod:'individual',usedQuantity:6,averageUnitCost:100,usedCost:600,allocations:[animal('calf','1','0000000001',2),animal('cattle','1','0000000002',4)]}});
const group=()=>({quantity:'4',costing:{targetType:'calfGroup',allocationMethod:'calfAgeWeighted',usedQuantity:4,averageUnitCost:100,usedCost:400,allocations:[animal('calf','2','0000000003',4)]}});
describe('stocktake individual allocation',()=>{
  it('permits distinct calf and cattle with overlapping local numeric IDs and mixed group usage',()=>expect(valid([individual(),group()])).toBe(true));
  it('rejects duplicate portable tag despite a different local ID',()=>{const row=individual();row.costing.allocations[1].earTag='1';expect(valid([row])).toBe(false);});
  it('rejects group overlap by tag or identity',()=>{const g=group();g.costing.allocations[0].earTag='0000000001';expect(valid([individual(),g])).toBe(false);});
  it('rejects a lost quantity or inflated cost',()=>{const row=individual();row.costing.allocations[0].allocatedQuantity=1;expect(valid([row])).toBe(false);const r=individual();r.costing.allocations[0].allocatedCost=201;expect(valid([r])).toBe(false);});
  it('does not change group-only behaviour',()=>expect(valid([group()])).toBe(true));
});
