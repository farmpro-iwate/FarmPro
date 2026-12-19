import { describe, expect, it, vi } from 'vitest';
import { getRetainedCalfProductionCost } from './cattleAcquisitionCost';
import { getAnimalExpenseTotals } from './expensesApi';
vi.mock('../storage/repository',()=>({getRecordById:vi.fn(async()=>({id:42,calfNumber:'0034'}))}));
vi.mock('./feedInventoryApi',()=>({getAnimalFeedCostTotal:vi.fn(async()=>100)}));
vi.mock('./expensesApi',()=>({getAnimalExpenseTotals:vi.fn()}));
vi.mock('./farmExpenseAllocation',()=>({getCalfFarmExpenseAllocation:vi.fn(async()=>30)}));
vi.mock('./breedingCattleAcquisitionAllocation',()=>({getBreedingCattleAcquisitionAllocationForCalf:vi.fn(async()=>({amount:20}))}));
describe('retained calf acquisition cost',()=>{
 it('does not replace an unconfirmed individual expense with zero',async()=>{
  vi.mocked(getAnimalExpenseTotals).mockRejectedValueOnce(new Error('個体別経費は要確認です'));
  await expect(getRetainedCalfProductionCost(42)).rejects.toThrow('個体別経費は要確認です');
 });
 it('still adds the confirmed expense and feed amounts',async()=>{
  vi.mocked(getAnimalExpenseTotals).mockResolvedValueOnce({medical:40,breeding:0,other:10,nonFeedTotal:50});
  await expect(getRetainedCalfProductionCost(42)).resolves.toBe(200);
 });
});
