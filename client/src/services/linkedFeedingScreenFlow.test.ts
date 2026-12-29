import 'fake-indexeddb/auto';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { clearStore,getAllRecords,saveRecordPreservingTimestamps } from '../storage/repository';
import { createFeeding,updateFeeding,deleteFeeding,getFeedingsList,emptyFeedingInput,hasLinkedFeedingFreeDeletes,getLinkedFeedingFreeDeletes,resolveLinkedFeedingFreeDelete,LinkedFeedingAllocationConfirmationRequired } from './feedingsApi';
import { createFeedInventory,getFeedInventoryList,updateFeedInventoryCosting,getAnimalFeedCostTotal,deleteFeedInventory,updateFeedInventory,recordToInput as inventoryInput } from './feedInventoryApi';
import { type LinkedFeedingRequest } from './linkedFeedingCommit';
const c=vi.hoisted(()=>({plan:'standard'}));
vi.mock('../plans/current-plan',()=>({getCurrentFarmProPlanId:()=>c.plan}));
vi.mock('./authClient',()=>({getAuthToken:()=> 'fixture-token',getStoredAuthUser:()=>({id:'fixture-user',farmId:'pair-screen-fixture'})}));
const at='2026-12-26T00:00:00.000Z';
const input={...emptyFeedingInput, feedingDate:'2026-12-26',target:'架空牛群',feedName:'架空飼料',amount:'3',unitPrice:'120',totalPrice:'360'};
let pair:any, requests:LinkedFeedingRequest[], lost:boolean, revision:number;
beforeEach(async()=>{
 c.plan='standard';vi.stubEnv('VITE_FARMPRO_LINKED_FEEDING','true');pair=undefined;requests=[];lost=false;revision=0;
 await clearStore('feedings');await clearStore('feedInventory');await clearStore('metadata');
 await saveRecordPreservingTimestamps('feedInventory',{id:'stock', transactionDate:'2026-12-25',feedName:'架空飼料',transactionType:'入庫',quantity:'10',unit:'kg',bagWeightKg:'',totalWeightKg:'',unitPrice:'100',totalPrice:'1000',supplier:'',memo:'',createdAt:at,updatedAt:at});
 vi.stubGlobal('fetch',vi.fn(async(url,init)=>{
  if(String(url)==='/api/feedings/linked-sync'&&init?.method==='POST'){
   const req=JSON.parse(String(init.body)) as LinkedFeedingRequest;requests.push(req);
   if(pair?.feeding.pairOperation!==req.operationId){
    if(req.feedingRevision!==(pair?.feeding.cloudUpdatedAt??null)||req.inventoryRevision!==(pair?.inventory.cloudUpdatedAt??null))return new Response(null,{status:409});
    const rev=new Date(Date.parse(at)+ ++revision*1000).toISOString();
    const common={cloudUpdatedAt:rev,pairOperation:req.operationId};
    pair=req.operation==='reprice'?{feeding:{...pair.feeding,...common},inventory:{...pair.inventory,...common,unitPrice:String(req.expectedCost!.averageUnitCost),totalPrice:String(req.expectedCost!.usedCost),costing:{...pair.inventory.costing,...req.expectedCost,allocations:pair.inventory.costing.allocations.map((a:any)=>({...a,allocatedCost:a.allocatedQuantity*req.expectedCost!.averageUnitCost}))}}}:req.operation==='allocate'?{feeding:{...pair.feeding,...common},inventory:{...pair.inventory,...common,costing:req.costing}}:req.operation==='delete'?{feeding:{...pair.feeding,...common,deletedAt:rev},inventory:{...pair.inventory,...common,deletedAt:rev}}:{
     feeding:{...req.feeding,...common},inventory:{...common,id:req.inventory.id,pairFeedingId:req.feeding.id,
      transactionDate:req.feeding.feedingDate,feedName:req.feeding.feedName,quantity:req.feeding.amount,unit:req.feeding.unit,transactionType:'出庫',memo:'飼料給与連動 [feeding:'+req.feeding.id.slice(8)+'] 対象:架空牛群',
      costing:req.allocationAdjustment?{...pair.inventory.costing,...req.expectedCost,allocations:pair.inventory.costing.allocations.map((a:any)=>({...a,allocatedQuantity:a.allocatedQuantity*req.expectedCost!.usedQuantity/pair.inventory.costing.usedQuantity,allocatedCost:a.allocatedCost*req.expectedCost!.usedCost/pair.inventory.costing.usedCost}))}:{targetType:'farm',allocationMethod:'none',allocations:[],...req.expectedCost},createdAt:at,updatedAt:rev}};
   }
   if(lost){lost=false;throw new TypeError('fixture response lost');}
   return Response.json(pair);
  }
  if(String(url)==='/api/feedings/linked-sync')return Response.json({feedings:pair?[pair.feeding]:[],inventory:pair?[pair.inventory]:[]});
  if(String(url)==='/api/feedings/record-sync')return Response.json(pair?[pair.feeding]:[]);
  if(String(url)==='/api/feed-inventory/record-sync')return Response.json(pair?[pair.inventory]:[]);
  throw new Error('Unexpected independent write '+String(url));
 }));
});
afterEach(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs();});
it('existing create/update/delete APIs send one joint operation and preserve estimate vs actual cost',async()=>{
 const row=await createFeeding(input);
 expect(requests).toHaveLength(1);
 expect(requests[0].expectedCost).toMatchObject({usedCost:300,usedQuantity:3});
 expect(row).toMatchObject({totalPrice:'360',cloudSyncPending:false});
 expect(await getFeedInventoryList()).toHaveLength(2);
 await updateFeeding(row.id,{...input,amount:'4',totalPrice:'480'});
 expect(requests).toHaveLength(2);
 expect(requests[1].expectedCost).toMatchObject({usedCost:400,usedQuantity:4});
 await deleteFeeding(row.id);
 expect(requests).toHaveLength(3);
 expect(await getAllRecords('feedings')).toHaveLength(0);
 expect(await getAllRecords('feedInventory')).toHaveLength(1);
});
it('replays the identical persisted operation after acknowledgement loss without extra outflow',async()=>{
 lost=true;await createFeeding(input);
 expect((await getAllRecords('feedings'))[0]).toMatchObject({cloudSyncPending:true});
 await getFeedingsList();
 expect(requests).toHaveLength(2);expect(requests[1]).toEqual(requests[0]);
 expect((await getAllRecords('feedings'))[0]).toMatchObject({cloudSyncPending:false});
 expect(await getAllRecords('feedInventory')).toHaveLength(2);
});
it('inventory-first receive restores both records atomically with actual server cost',async()=>{
 await createFeeding(input);await clearStore('feedings');await clearStore('feedInventory');
 await getFeedInventoryList();
 expect((await getAllRecords('feedings'))[0]).toMatchObject({amount:'3',totalPrice:'360',cloudSyncPending:false});
 expect((await getAllRecords('feedInventory'))[0]).toMatchObject({quantity:'3',costing:{usedCost:300},cloudSyncPending:false});
});
it('Free remains local without any pair request',async()=>{
 c.plan='free';const row=await createFeeding(input);await updateFeeding(row.id,{...input,amount:'4'});await deleteFeeding(row.id);
 expect(requests).toHaveLength(0);
 expect(await getAllRecords('feedings')).toHaveLength(0);
 expect(await getAllRecords('feedInventory')).toHaveLength(1);
});

it('existing cost allocation API commits both revisions without a second outflow',async()=>{
 const f=await createFeeding(input);
 const i=(await getFeedInventoryList()).find(row=>row.transactionType==='出庫')!;
 const costing={...i.costing!,targetType:'individual' as const,allocationMethod:'individual' as const,allocations:[{animalType:'calf' as const,animalId:'fixture-calf',earTag:'9999',animalName:'架空牛',weight:1,allocatedQuantity:3,allocatedCost:300}]};
 await updateFeedInventoryCosting(i.id,costing);
 expect(requests).toHaveLength(2);expect(requests[1].operation).toBe('allocate');
 expect(await getAllRecords('feedings')).toHaveLength(1);
 expect(await getAllRecords('feedInventory')).toHaveLength(2);
 expect((await getFeedInventoryList()).find(row=>row.id===i.id)).toMatchObject({quantity:'3',costing});
 await expect(updateFeeding(f.id,{...input,amount:'4'})).rejects.toThrow('原価配賦');
 expect(requests).toHaveLength(2);
});
it('lost allocation acknowledgement replays the identical request',async()=>{
 await createFeeding(input);
 const i=(await getFeedInventoryList()).find(row=>row.transactionType==='出庫')!;
 lost=true;await expect(updateFeedInventoryCosting(i.id,i.costing!)).rejects.toThrow('fixture response lost');
 await getFeedingsList();expect(requests).toHaveLength(3);expect(requests[2]).toEqual(requests[1]);
 expect(await getAllRecords('feedInventory')).toHaveLength(2);
});
it('restored pending intent lacking device ownership is never automatically sent',async()=>{
 lost=true;await createFeeding(input);
 const row=(await getAllRecords('feedings'))[0];
 const {pairRetryOrigin:_origin,...restored}=row;
 await saveRecordPreservingTimestamps('feedings',restored);
 await getFeedingsList();expect(requests).toHaveLength(1);
 expect((await getAllRecords('feedings'))[0]).toMatchObject({cloudSyncPending:true});
});

it('reprices linked individual cost from an acknowledged purchase correction, without adding stock movements',async()=>{
 await createFeeding(input);
 const row=(await getFeedInventoryList()).find(r=>r.transactionType==='出庫')!;
 const costing={...row.costing!,targetType:'individual' as const,allocationMethod:'individual' as const,allocations:[{animalType:'calf' as const,animalId:'fixture-calf',earTag:'9999',animalName:'架空牛',weight:1,allocatedQuantity:3,allocatedCost:300}]};
 await updateFeedInventoryCosting(row.id,costing);
 const stock=(await getAllRecords('feedInventory')).find(r=>r.id==='stock')!;
 await saveRecordPreservingTimestamps('feedInventory',{...stock,totalPrice:'1650',taxExcludedPrice:'1500',cloudUpdatedAt:at,cloudSyncPending:false});
 const now=(await getFeedInventoryList()).find(r=>r.id===row.id)!;
 expect(requests.at(-1)?.operation).toBe('reprice');
 expect(now).toMatchObject({quantity:'3',costing:{usedQuantity:3,usedCost:450,allocations:[{allocatedQuantity:3,allocatedCost:450}]}});
 expect(await getAllRecords('feedInventory')).toHaveLength(2);
 const count=requests.length;await getFeedInventoryList();expect(requests).toHaveLength(count);
});

it('keeps Free-period linked deletion local and protects both records after paid upgrade',async()=>{
 const row=await createFeeding(input);c.plan='free';await deleteFeeding(row.id);
 expect(await hasLinkedFeedingFreeDeletes()).toBe(true);
 expect(await getAllRecords('feedings')).toHaveLength(0);expect(await getAllRecords('feedInventory')).toHaveLength(1);
 c.plan='standard';expect(await getFeedingsList()).toHaveLength(0);expect(await getFeedInventoryList()).toHaveLength(1);
 expect(requests).toHaveLength(1);expect(await hasLinkedFeedingFreeDeletes()).toBe(true);
});
it('updates an allocated quantity only after explicit confirmation of the original allocation',async()=>{
 const f=await createFeeding(input);
 const i=(await getFeedInventoryList()).find(row=>row.transactionType==='出庫')!;
 const costing={...i.costing!,targetType:'individual' as const,allocationMethod:'individual' as const,allocations:[{animalType:'calf' as const,animalId:'fixture-calf',earTag:'9999',animalName:'架空牛',weight:1,allocatedQuantity:3,allocatedCost:300}]};
 await updateFeedInventoryCosting(i.id,costing);
 const error=await updateFeeding(f.id,{...input,amount:'4'}).catch(e=>e);
 expect(error).toBeInstanceOf(LinkedFeedingAllocationConfirmationRequired);
 expect(requests).toHaveLength(2);
 await updateFeeding(f.id,{...input,amount:'4'},error.original);
 expect(requests.at(-1)?.allocationAdjustment).toBe('preserve-ratio');
 expect((await getFeedInventoryList()).find(r=>r.id===i.id)).toMatchObject({quantity:'4',costing:{usedQuantity:4,usedCost:400,allocations:[{allocatedQuantity:4,allocatedCost:400}]}});
});

it('explicit confirmation after upgrade deletes both records, not during Free or refresh',async()=>{
 const row=await createFeeding(input);c.plan='free';await deleteFeeding(row.id);
 const marker=(await getLinkedFeedingFreeDeletes())[0];
 await expect(resolveLinkedFeedingFreeDelete(marker,'delete')).rejects.toThrow();
 c.plan='standard';await getFeedingsList();expect(requests).toHaveLength(1);
 await resolveLinkedFeedingFreeDelete(marker,'delete');expect(requests).toHaveLength(2);
 expect(await hasLinkedFeedingFreeDeletes()).toBe(false);expect(await getFeedingsList()).toHaveLength(0);expect(await getFeedInventoryList()).toHaveLength(1);
});
it('a changed cloud pair is not deleted by a stale Free marker; explicit restoration uses latest pair',async()=>{
 const row=await createFeeding(input);c.plan='free';await deleteFeeding(row.id);
 const marker=(await getLinkedFeedingFreeDeletes())[0];
 const rev='2026-12-26T00:01:00.000Z';pair.feeding={...pair.feeding,cloudUpdatedAt:rev,amount:'4'};pair.inventory={...pair.inventory,cloudUpdatedAt:rev,quantity:'4'};
 c.plan='standard';await expect(resolveLinkedFeedingFreeDelete(marker,'delete')).rejects.toThrow('別の端末');
 expect(await hasLinkedFeedingFreeDeletes()).toBe(true);expect(await getFeedingsList()).toHaveLength(0);
 await resolveLinkedFeedingFreeDelete(marker,'restore');expect(await hasLinkedFeedingFreeDeletes()).toBe(false);
 expect(await getFeedingsList()).toMatchObject([{amount:'4'}]);expect((await getFeedInventoryList()).find(r=>r.transactionType==='出庫')?.quantity).toBe('4');
});
it('keeps the exact delete marker after the cloud response is lost and accepts its acknowledged tombstone',async()=>{
 const row=await createFeeding(input);c.plan='free';await deleteFeeding(row.id);const marker=(await getLinkedFeedingFreeDeletes())[0];
 c.plan='standard';lost=true;await expect(resolveLinkedFeedingFreeDelete(marker,'delete')).rejects.toThrow();
 expect(await getLinkedFeedingFreeDeletes()).toEqual([marker]);expect(await getFeedingsList()).toHaveLength(0);expect(await hasLinkedFeedingFreeDeletes()).toBe(false);
 expect(requests).toHaveLength(2);
});

it('does not publish a confirmed individual cost while the purchase revision is pending',async()=>{
 await createFeeding(input);
 const stock=(await getAllRecords('feedInventory')).find(r=>r.id==='stock')!;
 await saveRecordPreservingTimestamps('feedInventory',{...stock,totalPrice:'1650',taxExcludedPrice:'1500',cloudSyncPending:true});
 const warned=vi.fn();await getFeedInventoryList(warned);expect(warned).toHaveBeenCalledWith(expect.stringContaining('確認待ち'));
 await expect(getAnimalFeedCostTotal('calf','fixture-calf')).rejects.toThrow('確認待ち');
 expect(requests).toHaveLength(1);
});

it('stop mode protects existing pair from independent inventory edit and deletion, existing feeding still updates as a pair',async()=>{
 const row=await createFeeding(input);const out=(await getFeedInventoryList()).find(r=>r.transactionType==='出庫')!;
 vi.stubEnv('VITE_FARMPRO_LINKED_FEEDING','false');
 await expect(deleteFeedInventory(out.id)).rejects.toThrow();
 await expect(updateFeedInventory(out.id,{...inventoryInput(out),quantity:'9'})).rejects.toThrow();
 expect((await getAllRecords('feedInventory')).find(r=>r.id===out.id)?.quantity).toBe('3');
 await updateFeeding(row.id,{...input,amount:'4'});expect(requests.at(-1)?.operation).toBe('save');
 expect((await getAllRecords('feedInventory')).find(r=>r.id===out.id)?.quantity).toBe('4');
 await deleteFeeding(row.id);expect(requests.at(-1)?.operation).toBe('delete');
 expect(await getAllRecords('feedings')).toHaveLength(0);expect(await getAllRecords('feedInventory')).toHaveLength(1);
});
it('stop mode receives both linked records on a fresh device, including inventory first',async()=>{
 await createFeeding(input);vi.stubEnv('VITE_FARMPRO_LINKED_FEEDING','false');
 await clearStore('feedings');await clearStore('feedInventory');await getFeedInventoryList();
 expect((await getAllRecords('feedings'))[0]).toMatchObject({amount:'3',cloudSyncPending:false});
 expect((await getAllRecords('feedInventory'))[0]).toMatchObject({quantity:'3',costing:{usedCost:300}});
 await clearStore('feedings');await clearStore('feedInventory');await getFeedingsList();
 expect((await getAllRecords('feedings'))[0]).toMatchObject({amount:'3'});expect((await getAllRecords('feedInventory'))[0]).toMatchObject({quantity:'3'});
});
it('stop mode retries an acknowledgement-lost pair and preserves Free deletion confirmation',async()=>{
 lost=true;const row=await createFeeding(input);vi.stubEnv('VITE_FARMPRO_LINKED_FEEDING','false');
 await getFeedingsList();expect(requests[1]).toEqual(requests[0]);
 c.plan='free';await deleteFeeding(row.id);expect(await hasLinkedFeedingFreeDeletes()).toBe(true);
 c.plan='standard';await getFeedingsList();expect(await getFeedingsList()).toHaveLength(0);
 const marker=(await getLinkedFeedingFreeDeletes())[0];await resolveLinkedFeedingFreeDelete(marker,'restore');
 expect(await hasLinkedFeedingFreeDeletes()).toBe(false);expect(await getFeedingsList()).toMatchObject([{amount:'3'}]);
});

it('stop mode reprices and allocates existing pairs without independent writes',async()=>{
 await createFeeding(input);const row=(await getFeedInventoryList()).find(r=>r.transactionType==='出庫')!;
 vi.stubEnv('VITE_FARMPRO_LINKED_FEEDING','false');
 const costing={...row.costing!,targetType:'individual' as const,allocationMethod:'individual' as const,allocations:[{animalType:'calf' as const,animalId:'fixture-calf',earTag:'9999',animalName:'架空牛',weight:1,allocatedQuantity:3,allocatedCost:300}]};
 await updateFeedInventoryCosting(row.id,costing);expect(requests.at(-1)?.operation).toBe('allocate');
 const stock=(await getAllRecords('feedInventory')).find(r=>r.id==='stock')!;
 await saveRecordPreservingTimestamps('feedInventory',{...stock,totalPrice:'1650',taxExcludedPrice:'1500',cloudUpdatedAt:at,cloudSyncPending:false});
 const corrected=(await getFeedInventoryList()).find(r=>r.id===row.id)!;
 expect(requests.at(-1)?.operation).toBe('reprice');expect(corrected.costing?.usedCost).toBe(450);expect(corrected.costing?.allocations[0].allocatedCost).toBe(450);
});
it('linked feeding shortage keeps the full actual quantity and an explicit uncertain cost',async()=>{
 await createFeeding({...input,amount:'12'});
 expect(requests[0].expectedCost).toMatchObject({usedQuantity:12,usedCost:0,averageUnitCost:0,valuationIssue:'stock-shortage'});
 expect((await getAllRecords('feedInventory')).find((r:any)=>r.transactionType==='出庫')).toMatchObject({quantity:'12',costing:{usedQuantity:12,valuationIssue:'stock-shortage'},cloudSyncPending:false});
});
it('Free recovery requires a corrected historical purchase and an unchanged reviewed ledger',async()=>{
 c.plan='free';
 await createFeeding({...input,amount:'12'});
 const {previewFeedValuationRecovery,confirmFeedValuationRecovery}=await import('./feedInventoryApi');
 await expect(previewFeedValuationRecovery('架空飼料','kg')).rejects.toThrow('VALUATION_REVIEW_REQUIRED');
 const rows=await getAllRecords<any>('feedInventory'),opening=rows.find(r=>r.id==='stock');
 await saveRecordPreservingTimestamps('feedInventory',{...opening,quantity:'20',totalPrice:'2000'});
 const preview=await previewFeedValuationRecovery('架空飼料','kg');
 expect(preview.changes[0].usedCost).toBe(1200);
 await saveRecordPreservingTimestamps('feedInventory',{...opening,quantity:'30',totalPrice:'3000'});
 await expect(confirmFeedValuationRecovery(preview)).rejects.toThrow('帳簿が変更');
 const next=await previewFeedValuationRecovery('架空飼料','kg');
 await confirmFeedValuationRecovery(next);
 const out=(await getAllRecords<any>('feedInventory')).find(r=>r.transactionType==='出庫');
 expect(out).toMatchObject({quantity:'12',costing:{usedQuantity:12,usedCost:1200}});
 expect(out.costing.valuationIssue).toBeUndefined();expect(requests).toHaveLength(0);
});

it('Free historical receipt correction automatically resolves only the uncertain amount',async()=>{
 c.plan='free';
 await createFeeding({...input,amount:'12'});
 const original=(await getAllRecords<any>('feedInventory')).find(r=>r.id==='stock');
 await updateFeedInventory(original.id,{...inventoryInput(original),quantity:'20',totalPrice:'2200',unitPrice:'100',taxExcludedPrice:'2000'});
 const rows=await getAllRecords<any>('feedInventory');
 const out=rows.find(r=>r.transactionType==='出庫');
 expect(out).toMatchObject({quantity:'12',costing:{usedQuantity:12,usedCost:1200,averageUnitCost:100}});
 expect(out.costing.valuationIssue).toBeUndefined();
 expect(rows).toHaveLength(2);expect(requests).toHaveLength(0);
 expect(await getAllRecords('feedings')).toHaveLength(1);
});
it('Free memo-only or still insufficient correction leaves the amount unconfirmed',async()=>{
 c.plan='free';await createFeeding({...input,amount:'12'});
 const original=(await getAllRecords<any>('feedInventory')).find(r=>r.id==='stock');
 await updateFeedInventory(original.id,{...inventoryInput(original),memo:'note'});
 await updateFeedInventory(original.id,{...inventoryInput(original),quantity:'11',totalPrice:'1100'});
 const out=(await getAllRecords<any>('feedInventory')).find(r=>r.transactionType==='出庫');
 expect(out.costing.valuationIssue).toBe('stock-shortage');expect(out.quantity).toBe('12');
 expect(requests).toHaveLength(0);
});
it('cloud receipt without acknowledgement does not send a valuation recovery',async()=>{
 await createFeeding({...input,amount:'12'});
 const original=(await getAllRecords<any>('feedInventory')).find(r=>r.id==='stock');
 const fetchMock=vi.mocked(fetch),originalFetch=fetchMock.getMockImplementation()!;
 const recovery=vi.fn();
 fetchMock.mockImplementation(async(url,init)=>{
   if(String(url).includes('/record-sync/feed-inventory%3Astock')&&init?.method==='PUT')return new Response(null,{status:503});
   if(String(url).includes('/valuation-recovery')){recovery();return new Response(null,{status:500});}
   return originalFetch(url,init);
 });
 await updateFeedInventory(original.id,{...inventoryInput(original),quantity:'20',totalPrice:'2000'});
 const rows=await getAllRecords<any>('feedInventory');
 expect(rows.find(r=>r.id==='stock')).toMatchObject({quantity:'20',cloudSyncPending:true});
 expect(rows.find(r=>r.transactionType==='出庫').costing.valuationIssue).toBe('stock-shortage');
 expect(recovery).not.toHaveBeenCalled();
});

it('acknowledged historical receipt correction resolves a cloud pair once and without new outflow',async()=>{
 await createFeeding({...input,amount:'12'});
 const original=(await getAllRecords<any>('feedInventory')).find(r=>r.id==='stock');
 const fetchMock=vi.mocked(fetch),originalFetch=fetchMock.getMockImplementation()!;
 const recovery=vi.fn();let receipt:any;
 fetchMock.mockImplementation(async(url,init)=>{
   if(String(url).includes('/record-sync/feed-inventory%3Astock')&&init?.method==='PUT'){
     receipt={...JSON.parse(String(init.body)),cloudUpdatedAt:'2026-12-26T00:01:00.000Z',cloudSyncPending:false};
     return Response.json(receipt);
   }
   if(String(url)==='/api/feed-inventory/record-sync'&&receipt)return Response.json([receipt,pair.inventory]);
   if(String(url).includes('/valuation-recovery')){
     const body=JSON.parse(String(init?.body));recovery(body);
     const rev='2026-12-26T00:02:00.000Z',operation='fixture-recovery';
     const {valuationIssue,...costing}=pair.inventory.costing;
     pair={feeding:{...pair.feeding,cloudUpdatedAt:rev,pairOperation:operation},
       inventory:{...pair.inventory,cloudUpdatedAt:rev,pairOperation:operation,
         unitPrice:'100',totalPrice:'1200',costing:{...costing,usedCost:1200,averageUnitCost:100}}};
     return Response.json({ok:true});
   }
   return originalFetch(url,init);
 });
 await updateFeedInventory(original.id,{...inventoryInput(original),quantity:'20',totalPrice:'2000'});
 expect(recovery).toHaveBeenCalledTimes(1);
 expect(recovery.mock.calls[0][0].changes).toMatchObject([{usedCost:1200,averageUnitCost:100}]);
 const rows=await getAllRecords<any>('feedInventory');
 expect(rows).toHaveLength(2);expect(rows.find(r=>r.transactionType==='出庫').costing).toMatchObject({usedCost:1200,usedQuantity:12});
 expect(rows.find(r=>r.transactionType==='出庫').costing.valuationIssue).toBeUndefined();
 expect(requests).toHaveLength(1);
});

it('concurrent cloud ledger change after receipt acknowledgement leaves automatic recovery paused',async()=>{
 await createFeeding({...input,amount:'12'});
 const original=(await getAllRecords<any>('feedInventory')).find(r=>r.id==='stock');
 const fetchMock=vi.mocked(fetch),originalFetch=fetchMock.getMockImplementation()!;
 let receipt:any;const recovery=vi.fn();
 fetchMock.mockImplementation(async(url,init)=>{
   if(String(url).includes('/record-sync/feed-inventory%3Astock')&&init?.method==='PUT'){
     receipt={...JSON.parse(String(init.body)),cloudUpdatedAt:'2026-12-26T00:01:00.000Z',cloudSyncPending:false};
     return Response.json(receipt);
   }
   if(String(url)==='/api/feed-inventory/record-sync'&&receipt)
     return Response.json([receipt,pair.inventory,{...receipt,id:'feed-inventory:concurrent',syncRecordId:'feed-inventory:concurrent',quantity:'1',totalPrice:'100'}]);
   if(String(url).includes('/valuation-recovery')){recovery();return new Response(null,{status:500});}
   return originalFetch(url,init);
 });
 await updateFeedInventory(original.id,{...inventoryInput(original),quantity:'20',totalPrice:'2000'});
 expect(recovery).not.toHaveBeenCalled();
 const rows=await getAllRecords<any>('feedInventory');
 expect(rows.find(r=>r.id==='stock')).toMatchObject({quantity:'20',cloudSyncPending:false});
 expect(rows.find(r=>r.transactionType==='出庫').costing.valuationIssue).toBe('stock-shortage');
 expect(rows).toHaveLength(3);
});

it('Free missing historical purchase automatically resolves only the previously uncertain usage',async()=>{
 c.plan='free';await createFeeding({...input,amount:'12'});
 const stock=(await getAllRecords<any>('feedInventory')).find(r=>r.id==='stock');
 await createFeedInventory({...inventoryInput(stock),transactionDate:'2026-12-24',quantity:'10',totalPrice:'1000'});
 const rows=await getAllRecords<any>('feedInventory');
 expect(rows).toHaveLength(3);
 expect(rows.find(r=>r.transactionType==='出庫').costing).toMatchObject({usedQuantity:12,usedCost:1200,averageUnitCost:100});
 expect(rows.find(r=>r.transactionType==='出庫').costing.valuationIssue).toBeUndefined();
 expect(await getAllRecords('feedings')).toHaveLength(1);expect(requests).toHaveLength(0);
});
it.each(['2026-12-26','2026-12-27'])('a same-day or later purchase (%s) cannot certify a historical shortage',async(date)=>{
 c.plan='free';await createFeeding({...input,amount:'12'});
 const stock=(await getAllRecords<any>('feedInventory')).find(r=>r.id==='stock');
 await createFeedInventory({...inventoryInput(stock),transactionDate:date,quantity:'10',totalPrice:'1000'});
 const rows=await getAllRecords<any>('feedInventory');expect(rows).toHaveLength(3);
 expect(rows.find(r=>r.transactionType==='出庫').costing.valuationIssue).toBe('stock-shortage');expect(requests).toHaveLength(0);
});
it('an unpriced historical receipt does not certify a shortage',async()=>{
 c.plan='free';await createFeeding({...input,amount:'12'});
 const stock=(await getAllRecords<any>('feedInventory')).find(r=>r.id==='stock');
 await createFeedInventory({...inventoryInput(stock),transactionDate:'2026-12-24',quantity:'10',unitPrice:'',totalPrice:'',taxExcludedPrice:''});
 const rows=await getAllRecords<any>('feedInventory');expect(rows).toHaveLength(3);
 expect(rows.find(r=>r.transactionType==='出庫').costing.valuationIssue).toBe('stock-shortage');expect(requests).toHaveLength(0);
});

it.each([true,false])('a newly entered cloud receipt only recovers after acknowledgement (%s)',async(acknowledged)=>{
 await createFeeding({...input,amount:'12'});
 const original=(await getAllRecords<any>('feedInventory')).find(r=>r.id==='stock');
 const confirmedStock={...original,cloudUpdatedAt:at,cloudSyncPending:false,syncRecordId:'feed-inventory:stock'};
 await saveRecordPreservingTimestamps('feedInventory',confirmedStock);
 const fetchMock=vi.mocked(fetch),originalFetch=fetchMock.getMockImplementation()!;
 const recovery=vi.fn();let receipt:any;
 fetchMock.mockImplementation(async(url,init)=>{
   if(String(url).startsWith('/api/feed-inventory/record-sync/')&&init?.method==='PUT'){
     if(!acknowledged)return new Response(null,{status:503});
     receipt={...JSON.parse(String(init.body)),cloudUpdatedAt:'2026-12-26T00:01:00.000Z',cloudSyncPending:false};
     return Response.json(receipt);
   }
   if(String(url)==='/api/feed-inventory/record-sync'&&receipt)return Response.json([{...confirmedStock,id:'feed-inventory:stock'},receipt,pair.inventory]);
   if(String(url).includes('/valuation-recovery')){
     recovery(JSON.parse(String(init?.body)));
     const rev='2026-12-26T00:02:00.000Z',operation='fixture-new-recovery';
     const {valuationIssue,...costing}=pair.inventory.costing;
     pair={feeding:{...pair.feeding,cloudUpdatedAt:rev,pairOperation:operation},
       inventory:{...pair.inventory,cloudUpdatedAt:rev,pairOperation:operation,
         unitPrice:'100',totalPrice:'1200',costing:{...costing,usedCost:1200,averageUnitCost:100}}};
     return Response.json({ok:true});
   }
   return originalFetch(url,init);
 });
 await createFeedInventory({...inventoryInput(original),transactionDate:'2026-12-24',quantity:'10',totalPrice:'1000'});
 const rows=await getAllRecords<any>('feedInventory');
 expect(rows).toHaveLength(3);expect(requests).toHaveLength(1);
 expect(recovery).toHaveBeenCalledTimes(acknowledged?1:0);
 const out=rows.find(r=>r.transactionType==='出庫');
 if(acknowledged){
   expect(recovery.mock.calls[0][0].changes).toMatchObject([{usedCost:1200,averageUnitCost:100}]);
   expect(out.costing.valuationIssue).toBeUndefined();
 }else{
   expect(rows.find(r=>r.transactionDate==='2026-12-24')).toMatchObject({cloudSyncPending:true});
   expect(out.costing.valuationIssue).toBe('stock-shortage');
 }
});

it('a new backdated receipt never changes the cost of an already confirmed usage',async()=>{
 c.plan='free';await createFeeding({...input,amount:'3'});
 await createFeeding({...input,feedingDate:'2026-12-27',amount:'12'});
 const stock=(await getAllRecords<any>('feedInventory')).find(r=>r.id==='stock');
 const before=(await getAllRecords<any>('feedInventory')).filter(r=>r.transactionType==='出庫');
 expect(before.find(r=>r.transactionDate==='2026-12-26').costing.usedCost).toBe(300);
 expect(before.find(r=>r.transactionDate==='2026-12-27').costing.valuationIssue).toBe('stock-shortage');
 await createFeedInventory({...inventoryInput(stock),transactionDate:'2026-12-24',quantity:'10',unitPrice:'200',totalPrice:'2000'});
 const after=(await getAllRecords<any>('feedInventory')).filter(r=>r.transactionType==='出庫');
 expect(after).toEqual(before);expect(requests).toHaveLength(0);
});
