// Structural check shared in behaviour by the client and the server.
// Existing group-only stocktakes retain their pre-existing validation.
type Allocation = {animalType:string; animalId:string; earTag:string; animalName:string; allocatedQuantity:number; allocatedCost:number};
type Row = {quantity?:string; costing?:{targetType:string; allocationMethod:string; usedQuantity:number; usedCost:number; averageUnitCost:number; allocations:Allocation[]}};
const key = (value: string) => /^\d+$/.test(value.trim()) ? value.trim().replace(/^0+(?=\d)/,'') : value.trim();
const near = (a:number,b:number) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a-b)<=0.001;
export function validStocktakeIndividualAllocation(rows: Row[]): boolean {
  const individual=rows.find(row=>row.costing?.targetType==='individual');
  if (!individual) return true;
  const snapshot=individual.costing!;
  if(snapshot.allocationMethod!=='individual'||!Array.isArray(snapshot.allocations)||!snapshot.allocations.length||
      !near(snapshot.usedQuantity,Number(individual.quantity))||!Number.isFinite(snapshot.averageUnitCost)||snapshot.averageUnitCost<0||
      !near(snapshot.usedCost,snapshot.usedQuantity*snapshot.averageUnitCost)) return false;
  const tags=new Set<string>(),ids=new Set<string>();
  let quantity=0,cost=0;
  for(const a of snapshot.allocations){
    if(!a||!['calf','cattle'].includes(a.animalType)||typeof a.animalId!=='string'||!a.animalId.trim()||
      typeof a.earTag!=='string'||!a.earTag.trim()||typeof a.animalName!=='string'||
      (!a.animalName.trim()&&!/^\d{10}$/.test(a.earTag.trim()))||
      !Number.isFinite(a.allocatedQuantity)||a.allocatedQuantity<=0||!Number.isFinite(a.allocatedCost)||a.allocatedCost<0||
      !near(a.allocatedCost,a.allocatedQuantity*snapshot.averageUnitCost))return false;
    const id=a.animalType+':'+a.animalId,tag=key(a.earTag);
    if(tags.has(tag)||ids.has(id))return false;
    tags.add(tag);ids.add(id);quantity+=a.allocatedQuantity;cost+=a.allocatedCost;
  }
  if(!near(quantity,snapshot.usedQuantity)||!near(cost,snapshot.usedCost))return false;
  // Never allow an explicitly allocated animal to receive an additional
  // automatic share from any of the group rows in the same stocktake.
  return rows.every(row=>row===individual||(
    Array.isArray(row.costing?.allocations)&&row.costing!.allocations.length>0&&row.costing!.allocations.every(a=>
      a && typeof a.earTag==='string' && !tags.has(key(a.earTag))&&!ids.has(a.animalType+':'+a.animalId))));
}
