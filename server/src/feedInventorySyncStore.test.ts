import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runWithFarm } from './farmContext';
import { readJson, writeJson } from './jsonStore';
import { listSyncedFeedInventory, syncFeedInventory, commitInventoryStocktake, type SyncedFeedInventoryRecord } from './feedInventorySyncStore';

const oldRoot = process.env.FARMPRO_DATA_DIR;
let root: string;
before(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'feed-inventory-receive-'));
  process.env.FARMPRO_DATA_DIR = root;
});
after(async () => {
  if (oldRoot === undefined) delete process.env.FARMPRO_DATA_DIR;
  else process.env.FARMPRO_DATA_DIR = oldRoot;
  await fs.rm(root, { recursive: true, force: true });
});

test('GET preserves original persisted revision and never rewrites a legacy row', async () => {
  await runWithFarm('feed-revision-fixture', async () => {
    const rows: SyncedFeedInventoryRecord[] = [
      { id: 'existing', transactionType: '出庫', quantity: '20', cloudUpdatedAt: '2026-01-01T09:00:00.000Z' },
      { id: 'legacy', updatedAt: '2026-01-02T09:00:00.000Z' },
      { id: 'tombstone', deletedAt: '2026-01-03T09:00:00.000Z' },
    ];
    await writeJson('feed-inventory-sync.json', rows);
    const first = await listSyncedFeedInventory();
    const second = await listSyncedFeedInventory();
    assert.deepEqual(first, second);
    assert.equal(first.find(r => r.id === 'existing')?.cloudUpdatedAt, rows[0].cloudUpdatedAt);
    assert.equal(first.find(r => r.id === 'legacy')?.cloudUpdatedAt, rows[1].updatedAt);
    assert.equal(first.find(r => r.id === 'tombstone')?.cloudUpdatedAt, rows[2].deletedAt);
    assert.deepEqual(await readJson<SyncedFeedInventoryRecord[]>('feed-inventory-sync.json', []), rows);
  });
});

test('write advances only its own revision, while simultaneous same-farm writes preserve every distinct record', async () => {
  await runWithFarm('feed-concurrency-fixture', async () => {
    const base = await syncFeedInventory('base', { id: 'base', quantity: '1' });
    const results = await Promise.all(Array.from({ length: 16 }, (_, i) =>
      syncFeedInventory('row-' + i, { id: 'row-' + i, quantity: String(i) })));
    const list = await listSyncedFeedInventory();
    assert.equal(list.length, 17);
    assert.equal(list.find(row => row.id === 'base')?.cloudUpdatedAt, base.cloudUpdatedAt);
    for (const result of results) assert.equal(list.find(row => row.id === result.id)?.cloudUpdatedAt, result.cloudUpdatedAt);
    const updated = await syncFeedInventory('base', { id: 'base', quantity: '2', cloudUpdatedAt: '1900-01-01T00:00:00Z' });
    assert.ok(Date.parse(updated.cloudUpdatedAt!) > Date.parse(base.cloudUpdatedAt!));
    assert.equal((await listSyncedFeedInventory()).find(row => row.id === 'base')?.quantity, '2');
  });
});

test('other farms receive none of these stock records', async () => {
  await runWithFarm('feed-other-fixture', async () => {
    assert.deepEqual(await listSyncedFeedInventory(), []);
    await syncFeedInventory('base', { id: 'base', quantity: '99' });
    assert.equal((await listSyncedFeedInventory())[0].quantity, '99');
  });
  await runWithFarm('feed-concurrency-fixture', async () => {
    assert.equal((await listSyncedFeedInventory()).find(row => row.id === 'base')?.quantity, '2');
  });
});

test('stocktake batch is atomic, exact-replay safe and rejects a second device stale ledger', async () => {
  await runWithFarm('stocktake-batch-test', async () => {
    const opening=await syncFeedInventory('opening',{id:'opening',feedName:'試験飼料',transactionDate:'2026-09-01',transactionType:'入庫',quantity:'100',unit:'kg'});
    const operationId='a'.repeat(32);
    const rows=['calfGroup','breedingCattleGroup'].map((target,i)=>({
      id:'feed-inventory:stocktake-'+operationId+'-'+target,feedName:'試験飼料',transactionDate:'2026-09-30',transactionType:'出庫',quantity:String(i?30:20),unit:'kg',
      costing:{targetType:target,allocationMethod:'equal',costUnit:'kg',averageUnitCost:10,usedQuantity:i?30:20,usedCost:i?300:200,allocations:[],calculatedAt:'2026-10-01'}
    })) as SyncedFeedInventoryRecord[];
    const batch={operationId,feedName:'試験飼料',monthEnd:'2026-09-30',unit:'kg',actual:50,expected:[{id:opening.id,revision:opening.cloudUpdatedAt!}],rows};
    await assert.rejects(commitInventoryStocktake({...batch,actual:60}),/RECORD_REVISION_CONFLICT/);
    assert.equal((await listSyncedFeedInventory()).length,1);
    const saved=await commitInventoryStocktake(batch);
    assert.equal(saved.length,2);
    assert.deepEqual(await commitInventoryStocktake(batch),JSON.parse(JSON.stringify(saved)));
    const other='b'.repeat(32);
    await assert.rejects(commitInventoryStocktake({...batch,operationId:other,rows:rows.map(r=>({...r,id:r.id.replace(operationId,other)}))}),/RECORD_REVISION_CONFLICT/);
    assert.equal((await listSyncedFeedInventory()).length,3);
  });
});

test('QR create-only retry never replaces changed or deleted records', async () => {
  await runWithFarm('qr-create-replay-test', async () => {
    const id='feed-inventory:qr-'+'c'.repeat(32);
    const input={id,feedName:'試験飼料',transactionDate:'2026-09-01',transactionType:'入庫',quantity:'2',unit:'kg',createdAt:'2026-09-01T08:00:00Z',updatedAt:'2026-09-01T08:00:00Z',cloudSyncPending:true};
    const saved=await syncFeedInventory(id,input,{ifNoneMatch:'*'});
    assert.equal((await syncFeedInventory(id,input,{ifNoneMatch:'*'})).cloudUpdatedAt,saved.cloudUpdatedAt);
    await syncFeedInventory(id,{...input,quantity:'3'});
    await assert.rejects(syncFeedInventory(id,input,{ifNoneMatch:'*'}),/RECORD_REVISION_CONFLICT/);
    assert.equal((await listSyncedFeedInventory())[0].quantity,'3');
    await syncFeedInventory(id,{id,deletedAt:'2026-09-02T08:00:00Z'});
    await assert.rejects(syncFeedInventory(id,input,{ifNoneMatch:'*'}),/RECORD_ALREADY_DELETED/);
  });
});

test('simultaneous independent outbound records preserve their original quantities and expose uncertainty after restock', async () => {
  const {inspectFeedInventoryValuation} = await import('./feedingPairCost');
  await runWithFarm('valuation-shortage-concurrent-fixture', async () => {
    const input=(id:string,transactionType:string,quantity:string,transactionDate:string,totalPrice='')=>({
      id,feedName:'試験飼料',transactionType,quantity,transactionDate,unit:'kg',bagWeightKg:'',totalWeightKg:'',totalPrice,
    });
    await syncFeedInventory('in',input('in','入庫','10','2026-12-01','1000'),{ifNoneMatch:'*'});
    await Promise.all([
      syncFeedInventory('out-a',input('out-a','出庫','7','2026-12-02'),{ifNoneMatch:'*'}),
      syncFeedInventory('out-b',input('out-b','出庫','7','2026-12-02'),{ifNoneMatch:'*'}),
    ]);
    await syncFeedInventory('restock',input('restock','入庫','10','2026-12-03','1200'),{ifNoneMatch:'*'});
    const rows=await listSyncedFeedInventory();
    const originals=await readJson<SyncedFeedInventoryRecord[]>('feed-inventory-sync.json',[]);
    assert.equal(rows.length,4);
    const valuation=inspectFeedInventoryValuation(rows.map(r=>({
      ...r, feedName:r.feedName||'', transactionDate:r.transactionDate||'', transactionType:r.transactionType||'',
      quantity:r.quantity||'', unit:r.unit||'', bagWeightKg:r.bagWeightKg||'',totalWeightKg:r.totalWeightKg||'',
      unitPrice:r.unitPrice||'',totalPrice:r.totalPrice||'',
    })),'試験飼料','kg');
    assert.deepEqual(valuation,{costUnit:'kg',quantityOnHand:6,inventoryValue:null,averageUnitCost:null,issue:'stock-shortage'});
    assert.deepEqual(await readJson<SyncedFeedInventoryRecord[]>('feed-inventory-sync.json',[]),originals);
  });
});

test('uncertain outbound valuation round-trips without zero-yen confirmation or deleting its movement', async () => {
  await runWithFarm('uncertain-outbound-fixture', async()=>{
    const costing={targetType:'farm',allocationMethod:'none',costUnit:'kg',usedQuantity:7,averageUnitCost:0,usedCost:0,
      valuationIssue:'stock-shortage',allocations:[],calculatedAt:'2026-12-02T00:00:00Z'} as const;
    const record:SyncedFeedInventoryRecord={id:'uncertain',feedName:'試験飼料',transactionType:'出庫',quantity:'7',unit:'kg',unitPrice:'',totalPrice:'',costing:{...costing,allocations:[]}};
    const saved=await syncFeedInventory(record.id,record);
    const received=(await listSyncedFeedInventory())[0];
    assert.equal(received.quantity,'7');
    assert.equal(received.unitPrice,'');
    assert.equal(received.totalPrice,'');
    assert.deepEqual(received.costing,saved.costing);
    assert.equal(received.costing?.valuationIssue,'stock-shortage');
  });
});

test('monthly stocktake uses the same legacy defaults as the received ledger: 25 kg to 15 kg', async () => {
  await runWithFarm('stocktake-legacy-defaults-fixture', async () => {
    const opening: SyncedFeedInventoryRecord = {id:'legacy-opening',feedName:'試験飼料',transactionDate:'2026-11-01',quantity:'25',updatedAt:'2026-11-01T00:00:00.000Z'};
    await writeJson('feed-inventory-sync.json',[opening]);
    const [received] = await listSyncedFeedInventory();
    assert.equal(received.unit,'kg');
    assert.equal(received.transactionType,'入庫');
    const operationId='d'.repeat(32);
    const row: SyncedFeedInventoryRecord = {
      id:'feed-inventory:stocktake-'+operationId+'-breedingCattleGroup',feedName:'試験飼料',
      transactionDate:'2026-11-30',transactionType:'出庫',quantity:'10',unit:'kg',
      costing:{targetType:'breedingCattleGroup',allocationMethod:'equal',costUnit:'kg',usedQuantity:10,averageUnitCost:100,usedCost:1000,allocations:[],calculatedAt:'2026-12-01'}
    };
    const batch={operationId,feedName:'試験飼料',monthEnd:'2026-11-30',unit:'kg',actual:15,
      expected:[{id:received.id,revision:received.cloudUpdatedAt!}],rows:[row]};
    await assert.rejects(commitInventoryStocktake({...batch,actual:14}),{reason:'STOCKTAKE_QUANTITY_MISMATCH'});
    await assert.rejects(commitInventoryStocktake({...batch,expected:[]}),{reason:'STOCKTAKE_LEDGER_CHANGED'});
    assert.deepEqual(await readJson('feed-inventory-sync.json',[]),[opening]);
    const saved=await commitInventoryStocktake(batch);
    assert.equal(saved.length,1);
    assert.equal(saved[0].quantity,'10');
    assert.deepEqual(await commitInventoryStocktake(batch),JSON.parse(JSON.stringify(saved)));
    const stored=await readJson<SyncedFeedInventoryRecord[]>('feed-inventory-sync.json',[]);
    assert.equal(stored.length,2);
    assert.deepEqual(stored[0],opening);
  });
});

test('undated stocktake records cannot be silently assigned to a past month', async () => {
  await runWithFarm('stocktake-undated-fixture',async()=>{
    const opening: SyncedFeedInventoryRecord = {id:'undated',feedName:'試験飼料',quantity:'25',unit:'kg',transactionType:'入庫',updatedAt:'2026-11-01T00:00:00.000Z'};
    await writeJson('feed-inventory-sync.json',[opening]);
    const operationId='e'.repeat(32);
    const row: SyncedFeedInventoryRecord = {id:'feed-inventory:stocktake-'+operationId+'-breedingCattleGroup',feedName:'試験飼料',transactionDate:'2026-11-30',transactionType:'出庫',quantity:'10',unit:'kg',
      costing:{targetType:'breedingCattleGroup',allocationMethod:'equal',costUnit:'kg',usedQuantity:10,averageUnitCost:100,usedCost:1000,allocations:[],calculatedAt:'2026-12-01'}};
    await assert.rejects(commitInventoryStocktake({operationId,feedName:'試験飼料',monthEnd:'2026-11-30',unit:'kg',actual:15,
      expected:[{id:opening.id,revision:opening.updatedAt!}],rows:[row]}),{reason:'STOCKTAKE_UNDATED_RECORD'});
    assert.deepEqual(await readJson('feed-inventory-sync.json',[]),[opening]);
  });
});

test('mixed individual and group stocktake preserves quantity, cost, exact replay and rejects overlap atomically', async()=>{
  await runWithFarm('stocktake-individual-fixture',async()=>{
    const opening:SyncedFeedInventoryRecord={id:'opening',feedName:'試験飼料',transactionDate:'2026-11-01',quantity:'25',unit:'kg',transactionType:'入庫',totalPrice:'2500',updatedAt:'2026-11-01T00:00:00Z'};
    await writeJson('feed-inventory-sync.json',[opening]);
    const op='a'.repeat(32);
    const allocation=(animalType:'calf'|'cattle',animalId:string,earTag:string,qty:number)=>({animalType,animalId,earTag,animalName:'架空牛',weight:1,allocatedQuantity:qty,allocatedCost:qty*100});
    const row=(targetType:'individual'|'calfGroup',quantity:number,allocations:ReturnType<typeof allocation>[]):SyncedFeedInventoryRecord=>({
      id:'feed-inventory:stocktake-'+op+'-'+targetType,feedName:'試験飼料',transactionDate:'2026-11-30',transactionType:'出庫',quantity:String(quantity),unit:'kg',
      costing:{targetType,allocationMethod:targetType==='individual'?'individual':'calfAgeWeighted',costUnit:'kg',usedQuantity:quantity,averageUnitCost:100,usedCost:quantity*100,allocations,calculatedAt:'2026-12-01'}
    });
    const indiv=row('individual',6,[allocation('calf','1','0000000001',2),allocation('cattle','1','0000000002',4)]);
    const group=row('calfGroup',4,[allocation('calf','2','0000000003',4)]);
    const batch={operationId:op,feedName:'試験飼料',monthEnd:'2026-11-30',unit:'kg',actual:15,expected:[{id:opening.id,revision:opening.updatedAt!}],rows:[indiv,group]};
    await assert.rejects(commitInventoryStocktake({...batch,rows:[indiv,row('calfGroup',4,[allocation('calf','1','0000000001',4)])]}),/INVALID_STOCKTAKE/);
    await assert.rejects(commitInventoryStocktake({...batch,actual:14}),{reason:'STOCKTAKE_QUANTITY_MISMATCH'});
    assert.deepEqual(await readJson('feed-inventory-sync.json',[]),[opening]);
    const saved=await commitInventoryStocktake(batch);
    assert.equal(saved.length,2);
    assert.equal(saved.reduce((sum,r)=>sum+Number(r.quantity),0),10);
    assert.equal(saved.reduce((sum,r)=>sum+r.costing!.usedCost,0),1000);
    assert.deepEqual(await commitInventoryStocktake(batch),JSON.parse(JSON.stringify(saved)));
    const other='b'.repeat(32);
    await assert.rejects(commitInventoryStocktake({...batch,operationId:other,rows:batch.rows.map(r=>({...r,id:r.id.replace(op,other)}))}),{reason:'STOCKTAKE_LEDGER_CHANGED'});
    const stored=await readJson<SyncedFeedInventoryRecord[]>('feed-inventory-sync.json',[]);
    assert.equal(stored.length,3);assert.deepEqual(stored[0],opening);
  });
});
