import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import type { Server } from 'node:http';
import express from 'express';
import { createPasswordHash, createToken, type AuthUser, type FarmProUser } from '../authStore';
import { requireAuth } from '../authMiddleware';
import { feedInventoryRouter } from './feedInventory';
import { feedingsRouter } from './feedings';

let root='',origin='',server:Server,tokens:string[]=[];
const prior = {...process.env};
const at='2026-12-26T00:00:00.000Z';
const req=(endpoint:string, method='GET',body?:unknown,session=0)=>
 fetch(origin+'/api/'+endpoint,{method,headers:{'Content-Type':'application/json',Authorization:'Bearer '+tokens[session]},...(body===undefined?{}:{body:JSON.stringify(body)})});
const json=async(endpoint:string, method='GET',body?:unknown,session=0)=>{
 const r=await req(endpoint,method,body,session);assert.equal(r.status,200,await r.clone().text());return r.json() as Promise<any>;
};
const snapshot=(session=0)=>json('feedings/linked-sync','GET',undefined,session);
const pair=(id:string,amount:string,operationId:string,prev?:any,operation='save')=>({
 operationId,operation,feeding:{id:'feeding:'+id,feedingDate:'2026-12-26',feedName:'fixture-feed',amount,unit:'kg',createdAt:at,updatedAt:at},
 inventory:{id:'feed-inventory:feeding-inventory:'+id},
 feedingRevision:prev?.feeding.cloudUpdatedAt??null,inventoryRevision:prev?.inventory.cloudUpdatedAt??null
});
const commit=(body:unknown,session=0)=>json('feedings/linked-sync','POST',body,session);
const stock=async(session=0)=>json('feed-inventory/record-sync/stock','PUT',{id:'stock',transactionDate:'2026-12-25',feedName:'fixture-feed',transactionType:'入庫',quantity:'10',unit:'kg',totalPrice:'1000',createdAt:at,updatedAt:at},session);
before(async()=>{
 root=await fs.mkdtemp(path.join(os.tmpdir(),'farmpro-pair-http-'));
 Object.assign(process.env,{FARMPRO_DATA_DIR:root,FARMPRO_AUTH_SECRET:'fixture-pair-only',NODE_ENV:'test',FARMPRO_LINKED_FEEDING_CREATION:'true'});
 const users:FarmProUser[]=['same-farm','same-farm','other-farm'].map((farmId,i)=>({id:'fixture-'+i,farmId,plan:'standard',farmName:'Fixture',name:'Fixture',email:'fixture-'+i+'@example.invalid',role:'owner',active:true,...createPasswordHash('fixture-only')}));
 tokens=users.map(user=>createToken(user as AuthUser));await fs.writeFile(path.join(root,'users.json'),JSON.stringify(users));
 const app=express();app.use(express.json());app.use('/api',requireAuth);
 app.use('/api/feed-inventory',feedInventoryRouter);app.use('/api/feedings',feedingsRouter);
 server=app.listen(0,'127.0.0.1');await once(server,'listening');const address=server.address();assert(address&&typeof address!=='string');origin='http://127.0.0.1:'+address.port;
});
after(async()=>{
 server?.closeAllConnections();if(server)await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
 for(const key of ['FARMPRO_DATA_DIR','FARMPRO_AUTH_SECRET','NODE_ENV','FARMPRO_LINKED_FEEDING_CREATION']){if(prior[key]===undefined)delete process.env[key];else process.env[key]=prior[key];}
 if(root)await fs.rm(root,{recursive:true,force:true});
});
test('linked create, edit and delete preserve stock and actual cost, retry and farm separation',async()=>{
 await stock();await stock(2);
 const create=pair('normal','2','create');
 const a=await commit(create);assert.equal(a.inventory.quantity,'2');assert.equal(a.inventory.costing.usedCost,200);
 assert.deepEqual(await commit(create,1),a);
 const b=await commit(pair('normal','3','edit',a));assert.equal(b.feeding.amount,'3');assert.equal(b.inventory.quantity,'3');assert.equal(b.inventory.costing.usedCost,300);
 const stale=await req('feedings/linked-sync','POST',pair('normal','4','stale',a),1);assert.equal(stale.status,409);
 const stable=await snapshot();assert.equal(stable.feedings.find((r:any)=>r.id===b.feeding.id).amount,'3');
 assert.equal(stable.inventory.find((r:any)=>r.id===b.inventory.id).quantity,'3');
 assert.equal((await snapshot(2)).feedings.length,0);
 const old=await req('feed-inventory/record-sync/'+encodeURIComponent(b.inventory.id),'PUT',{quantity:'5'});assert.equal(old.status,409);
 const oldF=await req('feedings/record-sync/'+encodeURIComponent(b.feeding.id),'DELETE');assert.equal(oldF.status,409);
 const del=pair('normal','3','delete',b,'delete');const d=await commit(del);
 assert.ok(d.feeding.deletedAt);assert.equal(d.inventory.deletedAt,d.feeding.deletedAt);
 assert.deepEqual(await commit(del,1),d);
 assert.equal((await req('feedings/linked-sync','POST',pair('normal','2','revive',d))).status,409);
 const final=await snapshot();assert.equal(final.inventory.filter((r:any)=>!r.deletedAt).length,1);
});
test('both revisions are checked before either write, concurrent winner is complete',async()=>{
 const a=await commit(pair('race','2','race-create'));const b=pair('race','3','race-a',a);const c=pair('race','4','race-b',a);
 const result=await Promise.all([req('feedings/linked-sync','POST',b),req('feedings/linked-sync','POST',c,1)]);
 assert.deepEqual(result.map(r=>r.status).sort(),[200,409]);
 const win=await result.find(r=>r.status===200)!.json() as any;
 assert.equal(win.feeding.amount,win.inventory.quantity);
 assert.equal(win.inventory.costing.usedCost,Number(win.feeding.amount)*100);
 const bad={...pair('race','5','bad-inventory',win),inventoryRevision:a.inventory.cloudUpdatedAt};
 assert.equal((await req('feedings/linked-sync','POST',bad)).status,409);
 const current=await snapshot();assert.equal(current.feedings.find((r:any)=>r.id===win.feeding.id).amount,win.feeding.amount);
 assert.equal(current.inventory.find((r:any)=>r.id===win.inventory.id).quantity,win.inventory.quantity);
});
test('interrupted durable commit recovers both files before a legacy read and remains stable',async()=>{
 const dir=path.join(root,'farms','same-farm');
 const before=await snapshot();
 const a=await commit(pair('recovery','1','recovery-create'));
 const after=await snapshot();
 // Simulate the exact process-stop boundary after writing the new feeding
 // file, before writing inventory or clearing the persisted redo record.
 await fs.writeFile(path.join(dir,'feeding-pair-redo.json'),JSON.stringify(after));
 await fs.writeFile(path.join(dir,'feed-inventory-sync.json'),JSON.stringify(before.inventory));
 const inventory=await json('feed-inventory/record-sync');
 assert.equal(inventory.find((row:any)=>row.id===a.inventory.id).quantity,'1');
 assert.deepEqual(await snapshot(),after);
 assert.equal(JSON.parse(await fs.readFile(path.join(dir,'feeding-pair-redo.json'),'utf8')),null);
 assert.deepEqual(await snapshot(),after);
});
test('rejects malformed and unrelated inventory identity without altering records',async()=>{
 const before=await snapshot();
 const wrong={...pair('wrong','2','wrong'),inventory:{id:'stock'}};
 assert.equal((await req('feedings/linked-sync','POST',wrong)).status,409);
 assert.equal((await req('feedings/linked-sync','POST',{...pair('bad','bad','bad')})).status,400);
 assert.equal((await req('feedings/linked-sync','POST',{...pair('missing','2','missing'),feedingRevision:undefined})).status,400);
 assert.deepEqual(await snapshot(),before);
});
test('bag conversion and tax-excluded purchase cost preserve existing moving average rules',async()=>{
 await json('feed-inventory/record-sync/bag-stock','PUT',{id:'bag-stock',transactionDate:'2026-12-25',feedName:'fixture-bag',transactionType:'入庫',quantity:'2',unit:'袋',bagWeightKg:'25',totalWeightKg:'50',unitPrice:'1375',totalPrice:'2750',taxExcludedPrice:'2500',createdAt:at,updatedAt:at});
 const body=pair('bag','1','bag-create');body.feeding.feedName='fixture-bag';body.feeding.unit='袋';
 const a=await commit(body);
 assert.equal(a.inventory.quantity,'1');assert.equal(a.inventory.bagWeightKg,'25');assert.equal(a.inventory.totalWeightKg,'25');
 assert.equal(a.inventory.costing.costUnit,'kg');assert.equal(a.inventory.costing.averageUnitCost,50);
 assert.equal(a.inventory.costing.usedQuantity,25);assert.equal(a.inventory.costing.usedCost,1250);
 const edit=pair('bag','0.5','bag-edit',a);edit.feeding.feedName='fixture-bag';edit.feeding.unit='袋';
 const b=await commit(edit);assert.equal(b.inventory.totalWeightKg,'12.5');assert.equal(b.inventory.costing.usedCost,625);
 const del=pair('bag','0.5','bag-delete',b,'delete');await commit(del);
 const snapshotRows=await snapshot();assert.equal(snapshotRows.inventory.filter((row:any)=>row.feedName==='fixture-bag'&&!row.deletedAt).length,1);
});
test('local and cloud cost disagreement fails closed before either ledger changes',async()=>{
 const before=await snapshot();
 const body={...pair('cost-mismatch','2','cost-mismatch'),expectedCost:{costUnit:'kg',usedQuantity:2,usedCost:999,averageUnitCost:499.5}};
 assert.equal((await req('feedings/linked-sync','POST',body)).status,409);
 assert.deepEqual(await snapshot(),before);
 const accurate={...body,operationId:'cost-match',expectedCost:{costUnit:'kg',usedQuantity:2,usedCost:200,averageUnitCost:100}};
 const result=await commit(accurate);
 assert.equal(result.inventory.costing.usedCost,200);
 assert.deepEqual(await commit(accurate),result);
});

test('allocation only preserves stock, uses both revisions, and survives description edits',async()=>{
 await json('feed-inventory/record-sync/allocation-stock','PUT',{id:'allocation-stock',transactionDate:'2026-12-25',feedName:'fixture-allocation',transactionType:'入庫',quantity:'10',unit:'kg',totalPrice:'1000',createdAt:at,updatedAt:at});
 const initial=pair('allocated','3','allocated-create');initial.feeding.feedName='fixture-allocation';
 const a=await commit(initial);
 const costing={...a.inventory.costing,targetType:'individual',allocationMethod:'individual',allocations:[{animalType:'calf',animalId:'fixture-calf',earTag:'9999',animalName:'Fixture',weight:1,allocatedQuantity:3,allocatedCost:300}]};
 const allocation={...pair('allocated','3','allocated-cost',a,'allocate'),costing};allocation.feeding.feedName='fixture-allocation';
 const b=await commit(allocation);
 assert.equal(b.inventory.quantity,'3');assert.equal(b.feeding.amount,'3');assert.deepEqual(b.inventory.costing,costing);
 assert.deepEqual(await commit(allocation,1),b);
 const forged={...allocation,operationId:'bad-cost',feedingRevision:b.feeding.cloudUpdatedAt,inventoryRevision:b.inventory.cloudUpdatedAt,costing:{...costing,usedCost:999}};
 assert.equal((await req('feedings/linked-sync','POST',forged)).status,400);
 const edit=pair('allocated','3','allocated-memo',b);edit.feeding.feedName='fixture-allocation';
 const c=await commit({...edit,feeding:{...edit.feeding,memo:'memo update'}});
 assert.deepEqual(c.inventory.costing,costing);
 const changed=pair('allocated','4','allocated-qty',c);changed.feeding.feedName='fixture-allocation';
 assert.equal((await req('feedings/linked-sync','POST',changed)).status,409);
 const adjusted=await commit({...changed,operationId:'allocated-qty-confirmed',allocationAdjustment:'preserve-ratio'});
 assert.equal(adjusted.feeding.amount,'4');assert.equal(adjusted.inventory.costing.usedCost,400);
 assert.equal(adjusted.inventory.costing.allocations[0].allocatedQuantity,4);
 assert.equal(adjusted.inventory.costing.allocations[0].allocatedCost,400);
 const current=await snapshot();assert.equal(current.inventory.filter((r:any)=>r.feedName==='fixture-allocation'&&!r.deletedAt).length,2);
});

test('purchase correction reprices a linked allocation without changing physical or actual distribution quantities',async()=>{
 const purchase={id:'repricing-stock',transactionDate:'2026-12-25',feedName:'fixture-repricing',transactionType:'入庫',quantity:'10',unit:'kg',totalPrice:'1000',createdAt:at,updatedAt:at};
 await json('feed-inventory/record-sync/repricing-stock','PUT',purchase);
 const input=pair('repriced','3','reprice-create');input.feeding.feedName='fixture-repricing';
 const a=await commit(input);
 const costing={...a.inventory.costing,targetType:'individual',allocationMethod:'individual',allocations:[{animalType:'calf',animalId:'fixture-calf',earTag:'9999',animalName:'Fixture',weight:1,allocatedQuantity:3,allocatedCost:300}]};
 const allocation={...pair('repriced','3','reprice-allocate',a,'allocate'),costing};allocation.feeding.feedName='fixture-repricing';
 const b=await commit(allocation);
 await json('feed-inventory/record-sync/repricing-stock','PUT',{...purchase,totalPrice:'1650',taxExcludedPrice:'1500'});
 const correction={...pair('repriced','3','reprice-cost',b,'reprice'),expectedCost:{costUnit:'kg',usedQuantity:3,usedCost:450,averageUnitCost:150}};
 correction.feeding.feedName='fixture-repricing';
 const forged={...correction,operationId:'reprice-stale-local',expectedCost:{...correction.expectedCost,usedCost:600,averageUnitCost:200}};
 assert.equal((await req('feedings/linked-sync','POST',forged)).status,409);
 const c=await commit(correction);
 assert.equal(c.feeding.amount,'3');assert.equal(c.inventory.quantity,'3');
 assert.equal(c.inventory.costing.usedCost,450);assert.equal(c.inventory.costing.allocations[0].allocatedQuantity,3);assert.equal(c.inventory.costing.allocations[0].allocatedCost,450);
 assert.deepEqual(await commit(correction,1),c);
 const rows=(await snapshot(1)).inventory.filter((r:any)=>r.feedName==='fixture-repricing'&&!r.deletedAt);
 assert.equal(rows.reduce((n:number,r:any)=>n+(r.transactionType==='入庫'?1:-1)*Number(r.quantity),0),7);
});

test('stopping new pairs rejects stale-client admission, preserves retry and existing maintenance',async()=>{
 const create=pair('stop-existing','2','stop-create');const a=await commit(create);
 const previous=process.env.FARMPRO_LINKED_FEEDING_CREATION;delete process.env.FARMPRO_LINKED_FEEDING_CREATION;
 try {
   const before=await snapshot();
   assert.equal((await req('feedings/linked-sync','POST',pair('stop-new','1','stop-new'))).status,403);
   assert.deepEqual(await snapshot(),before);
   assert.deepEqual(await commit(create,1),a);
   assert.equal((await req('feed-inventory/record-sync/'+encodeURIComponent(a.inventory.id),'DELETE')).status,409);
   const b=await commit(pair('stop-existing','3','stop-edit',a));
   assert.equal(b.inventory.quantity,'3');
   const d=await commit(pair('stop-existing','3','stop-delete',b,'delete'));
   assert.equal(d.feeding.deletedAt,d.inventory.deletedAt);
 } finally {if(previous===undefined)delete process.env.FARMPRO_LINKED_FEEDING_CREATION;else process.env.FARMPRO_LINKED_FEEDING_CREATION=previous;}
});
