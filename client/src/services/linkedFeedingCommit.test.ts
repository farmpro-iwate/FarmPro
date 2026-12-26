import 'fake-indexeddb/auto';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { clearStore, getRecordById, saveRecordPreservingTimestamps } from '../storage/repository';
import { applyLinkedFeedingCommit, linkedFeedingOwner, sendLinkedFeedingCommit, type LinkedFeedingRequest } from './linkedFeedingCommit';

const context=vi.hoisted(()=>({farm:'pair-test-farm',token:'fixture-token'}));
vi.mock('./authClient',()=>({getAuthToken:()=>context.token,getStoredAuthUser:()=>({id:'fixture-user',farmId:context.farm})}));
const at='2026-12-26T00:00:00.000Z',rev='2026-12-26T00:00:01.000Z';
const localIds={feeding:'f',inventory:'i'};
const localF={id:'f',amount:'2',cloudSyncPending:true,createdAt:at,updatedAt:at};
const localI={id:'i',quantity:'2',cloudSyncPending:true,createdAt:at,updatedAt:at};
const expected={feeding:localF,inventory:localI};
const request:LinkedFeedingRequest={operationId:'fixture-op',operation:'save',feeding:{id:'feeding:f',amount:'2',unit:'kg',feedName:'fixture',feedingDate:'2026-12-26'},inventory:{id:'feed-inventory:i'},feedingRevision:null,inventoryRevision:null};
const response={feeding:{id:'feeding:f',amount:'2',unit:'kg',feedName:'fixture',feedingDate:'2026-12-26',cloudUpdatedAt:rev,pairOperation:'fixture-op'},inventory:{id:'feed-inventory:i',quantity:'2',unit:'kg',transactionType:'出庫',pairFeedingId:'feeding:f',feedName:'fixture',transactionDate:'2026-12-26',cloudUpdatedAt:rev,pairOperation:'fixture-op',costing:{usedCost:200}}};
beforeEach(async()=>{context.farm='pair-test-farm';context.token='fixture-token';await clearStore('feedings');await clearStore('feedInventory');await saveRecordPreservingTimestamps('feedings',localF);await saveRecordPreservingTimestamps('feedInventory',localI);});
afterEach(()=>vi.unstubAllGlobals());
it('applies both acknowledged records including server cost in one local transaction',async()=>{
 const owner=linkedFeedingOwner();
 vi.stubGlobal('fetch',vi.fn(async()=>Response.json(response)));
 const saved=await sendLinkedFeedingCommit(owner,request);
 await applyLinkedFeedingCommit(owner,request,saved,localIds,expected);
 expect(await getRecordById('feedings','f')).toMatchObject({id:'f',cloudUpdatedAt:rev,cloudSyncPending:false});
 expect(await getRecordById('feedInventory','i')).toMatchObject({id:'i',cloudUpdatedAt:rev,cloudSyncPending:false,costing:{usedCost:200}});
});
it('does not acknowledge either record after a local edit during network request',async()=>{
 const owner=linkedFeedingOwner();
 await saveRecordPreservingTimestamps('feedInventory',{...localI,quantity:'3'});
 await expect(applyLinkedFeedingCommit(owner,request,response,localIds,expected)).rejects.toThrow('変更');
 expect(await getRecordById('feedings','f')).toEqual(localF);
 expect(await getRecordById('feedInventory','i')).toMatchObject({quantity:'3',cloudSyncPending:true});
});
it('rejects mismatched responses and conflicts without changing either local row',async()=>{
 const owner=linkedFeedingOwner();
 vi.stubGlobal('fetch',vi.fn(async()=>Response.json({...response,inventory:{...response.inventory,quantity:'4'}})));
 await expect(sendLinkedFeedingCommit(owner,request)).rejects.toThrow('一致');
 vi.stubGlobal('fetch',vi.fn(async()=>Response.json({}, {status:409})));
 await expect(sendLinkedFeedingCommit(owner,request)).rejects.toThrow('別の端末');
 expect(await getRecordById('feedings','f')).toEqual(localF);
 expect(await getRecordById('feedInventory','i')).toEqual(localI);
});
it('ignores acknowledgements after switching account or farm',async()=>{
 const owner=linkedFeedingOwner();
 vi.stubGlobal('fetch',vi.fn(async()=>{context.farm='second-farm';return Response.json(response);}));
 await expect(sendLinkedFeedingCommit(owner,request)).rejects.toThrow('変わりました');
 context.farm='pair-test-farm';
 expect(await getRecordById('feedings','f')).toEqual(localF);
 expect(await getRecordById('feedInventory','i')).toEqual(localI);
});
it('paired deletion removes both records only after matching acknowledgement',async()=>{
 const owner=linkedFeedingOwner();
 const del={...request,operation:'delete' as const};
 const result={feeding:{...response.feeding,deletedAt:rev},inventory:{...response.inventory,deletedAt:rev}};
 await applyLinkedFeedingCommit(owner,del,result,localIds,expected);
 expect(await getRecordById('feedings','f')).toBeUndefined();
 expect(await getRecordById('feedInventory','i')).toBeUndefined();
});
